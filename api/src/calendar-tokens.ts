// calendar-tokens.ts
// Outbound ICS subscription tokens: mint, resolve, list, revoke.
//
// A token is an opaque bearer credential — `cl_cal_` + 32 random bytes,
// base64url. Only its SHA-256 hash is stored, in the registry `calendar_tokens`
// table, because the table is auth routing (token -> family + user), not
// per-family application data. A presented `GET /api/cal/:token.ics` must
// resolve before any family SQLCipher file is opened, exactly like the MCP
// tokens. The plaintext is returned to the caller exactly once, at creation, and
// is never persisted or logged.
//
// A token acts as the user who minted it, so the exported feed obeys the same
// privacy boundary as the rest of the API:
//   `visibility = 'family' OR owner_user_id = <user_id>`.
// `scope` narrows it further, and `include_completed` decides whether done tasks
// appear (prefixed with `✓`).
//
// SHA-256, not bcrypt: the token is 256 bits of uniform randomness, so there is
// no dictionary to slow down, and verification must be fast on every request.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ensureRegistry } from './namespaces';

/** Fixed prefix so a leaked token is greppable and non-calendar credentials are rejected before any DB read. */
export const CALENDAR_TOKEN_PREFIX = 'cl_cal_';

/** How many leading characters of the plaintext are stored for display in listings. */
const PREFIX_DISPLAY_LENGTH = 14;

export type CalendarScope = 'all' | 'family' | 'assigned';
export const ALL_CALENDAR_SCOPES: CalendarScope[] = ['all', 'family', 'assigned'];

export function normalizeCalendarScope(value: unknown): CalendarScope {
  return value === 'family' || value === 'assigned' ? value : 'all';
}

export interface CalendarTokenSummary {
  id: string;
  name: string | null;
  scope: CalendarScope;
  includeCompleted: boolean;
  /** First few characters of the plaintext, safe to show in a listing. */
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ResolvedCalendarToken {
  id: string;
  familyId: string;
  userId: string;
  scope: CalendarScope;
  includeCompleted: boolean;
}

export interface CreateCalendarTokenOptions {
  name?: string | null;
  scope?: CalendarScope;
  includeCompleted?: boolean;
}

export function hashCalendarToken(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

/** A fresh plaintext token. The caller must return `plaintext` to the user and store only `hash`. */
export function generateCalendarToken(): { plaintext: string; hash: string; prefix: string } {
  const plaintext = CALENDAR_TOKEN_PREFIX + randomBytes(32).toString('base64url');
  return {
    plaintext,
    hash: hashCalendarToken(plaintext),
    prefix: plaintext.slice(0, PREFIX_DISPLAY_LENGTH),
  };
}

function summaryFromRow(row: Record<string, unknown>): CalendarTokenSummary {
  return {
    id: String(row.id),
    name: row.name == null ? null : String(row.name),
    scope: normalizeCalendarScope(row.scope),
    includeCompleted: Number(row.include_completed ?? 0) === 1,
    tokenPrefix: String(row.token_prefix ?? ''),
    createdAt: String(row.created_at),
    lastUsedAt: row.last_used_at == null ? null : String(row.last_used_at),
  };
}

/** Create and store a token. The plaintext is returned once and not recoverable. */
export async function createCalendarToken(
  familyId: string,
  userId: string,
  options: CreateCalendarTokenOptions = {},
): Promise<{ id: string; plaintext: string; summary: CalendarTokenSummary }> {
  const registry = await ensureRegistry();
  const id = randomUUID();
  const { plaintext, hash, prefix } = generateCalendarToken();
  const createdAt = new Date().toISOString();
  const scope = normalizeCalendarScope(options.scope);
  const includeCompleted = options.includeCompleted ? 1 : 0;
  const name = options.name?.trim() ? options.name.trim() : null;

  await registry.execute({
    sql: `INSERT INTO calendar_tokens
            (id, family_id, user_id, name, token_hash, token_prefix, scope, include_completed, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [id, familyId, userId, name, hash, prefix, scope, includeCompleted, createdAt],
  });

  return {
    id,
    plaintext,
    summary: {
      id,
      name,
      scope,
      includeCompleted: includeCompleted === 1,
      tokenPrefix: prefix,
      createdAt,
      lastUsedAt: null,
    },
  };
}

/** One user's tokens in the family, newest first. Scoped so it can never list another user's. */
export async function listCalendarTokens(
  familyId: string,
  userId: string,
): Promise<CalendarTokenSummary[]> {
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: `SELECT id, name, token_prefix, scope, include_completed, created_at, last_used_at
          FROM calendar_tokens
          WHERE family_id = ? AND user_id = ? AND revoked_at IS NULL
          ORDER BY created_at DESC`,
    args: [familyId, userId],
  });
  return res.rows.map((row) => summaryFromRow(row as Record<string, unknown>));
}

/**
 * Revoke a token. Scoped by family *and* user; returns whether a row was
 * revoked. Revocation is a soft delete (`revoked_at`) so the audit trail
 * survives, but resolution treats it as gone immediately.
 */
export async function revokeCalendarToken(
  familyId: string,
  userId: string,
  id: string,
): Promise<boolean> {
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: `UPDATE calendar_tokens SET revoked_at = ?
          WHERE id = ? AND family_id = ? AND user_id = ? AND revoked_at IS NULL`,
    args: [new Date().toISOString(), id, familyId, userId],
  });
  return Number(res.rowsAffected ?? 0) > 0;
}

/** Record a successful use. Best-effort: a failure here must not fail the read. */
async function touchCalendarToken(id: string): Promise<void> {
  try {
    const registry = await ensureRegistry();
    await registry.execute({
      sql: 'UPDATE calendar_tokens SET last_used_at = ? WHERE id = ?',
      args: [new Date().toISOString(), id],
    });
  } catch {
    // last_used_at is observability, not correctness.
  }
}

/**
 * Resolve a presented token to its family + user. Returns null for anything
 * unknown, revoked, expired or malformed — the same null for every case, so
 * there is nothing to probe. The `cl_cal_` prefix is checked before hashing so
 * a stray JWT never reaches the token table. Updates `last_used_at`
 * best-effort on success.
 */
export async function resolveCalendarToken(
  plaintext: string | null | undefined,
): Promise<ResolvedCalendarToken | null> {
  if (!plaintext || !plaintext.startsWith(CALENDAR_TOKEN_PREFIX)) return null;
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: `SELECT id, family_id, user_id, scope, include_completed, revoked_at
          FROM calendar_tokens WHERE token_hash = ? LIMIT 1`,
    args: [hashCalendarToken(plaintext)],
  });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  if (row.revoked_at !== null && row.revoked_at !== undefined) return null;
  await touchCalendarToken(String(row.id));
  return {
    id: String(row.id),
    familyId: String(row.family_id),
    userId: String(row.user_id),
    scope: normalizeCalendarScope(row.scope),
    includeCompleted: Number(row.include_completed ?? 0) === 1,
  };
}
