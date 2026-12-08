// mcp/tokens.ts
// Agent access tokens: mint, resolve, list, revoke.
//
// A token is an opaque bearer credential — `cl_mcp_` + 32 random bytes,
// base64url. Only its SHA-256 hash is stored, in the registry `mcp_tokens`
// table, because the table is auth routing (token -> family + user), not
// per-family application data. The plaintext is returned to the caller exactly
// once, at creation, and is never persisted or logged.
//
// Every token carries the `user_id` of the person who minted it, so an MCP call
// acts as that user and sees exactly what they see: `visibility = 'family' OR
// owner_user_id = <user_id>`. A token can additionally be narrowed to `read`
// only and/or to family-shared items only (`allow_private = 0`).
//
// SHA-256, not bcrypt: the token is 256 bits of uniform randomness, so there is
// no dictionary to slow down, and verification must be fast on every request.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ensureRegistry } from '../namespaces';

/** Fixed prefix so a leaked token is greppable and non-MCP credentials are rejected before any DB read. */
export const MCP_TOKEN_PREFIX = 'cl_mcp_';

/** How many leading characters of the plaintext are stored for display in listings. */
const PREFIX_DISPLAY_LENGTH = 14;

export type McpScope = 'read' | 'write';
export const ALL_SCOPES: McpScope[] = ['read', 'write'];

export interface McpTokenSummary {
  id: string;
  name: string | null;
  /** Always includes `read`; includes `write` unless the token is read-only. */
  scopes: McpScope[];
  allowPrivate: boolean;
  /** First few characters of the plaintext, safe to show in a listing. */
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface ResolvedMcpToken {
  id: string;
  familyId: string;
  userId: string;
  scopes: McpScope[];
  allowPrivate: boolean;
}

export interface CreateMcpTokenOptions {
  name?: string | null;
  scopes?: McpScope[];
  allowPrivate?: boolean;
  expiresAt?: string | null;
}

export function hashMcpToken(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

/** A fresh plaintext token. The caller must return `plaintext` to the user and store only `hash`. */
export function generateMcpToken(): { plaintext: string; hash: string; prefix: string } {
  const plaintext = MCP_TOKEN_PREFIX + randomBytes(32).toString('base64url');
  return {
    plaintext,
    hash: hashMcpToken(plaintext),
    prefix: plaintext.slice(0, PREFIX_DISPLAY_LENGTH),
  };
}

/** Normalise a caller-supplied scope set: unique, ordered, and read-implying. */
export function normalizeScopes(input: readonly string[] | null | undefined): McpScope[] {
  const set = new Set<McpScope>();
  for (const raw of input ?? []) {
    const value = String(raw).trim().toLowerCase();
    if (value === 'read' || value === 'write') set.add(value);
  }
  // A token that may write may obviously also read; make that explicit.
  if (set.size === 0) return ['read'];
  if (set.has('write')) set.add('read');
  return ALL_SCOPES.filter((s) => set.has(s));
}

function parseScopes(raw: unknown): McpScope[] {
  if (raw === null || raw === undefined) return ['read', 'write'];
  return normalizeScopes(String(raw).split(','));
}

function summaryFromRow(row: Record<string, unknown>): McpTokenSummary {
  return {
    id: String(row.id),
    name: row.name == null ? null : String(row.name),
    scopes: parseScopes(row.scopes),
    allowPrivate: Number(row.allow_private ?? 1) === 1,
    tokenPrefix: String(row.token_prefix ?? ''),
    createdAt: String(row.created_at),
    lastUsedAt: row.last_used_at == null ? null : String(row.last_used_at),
    expiresAt: row.expires_at == null ? null : String(row.expires_at),
  };
}

/** Create and store a token. The plaintext is returned once and not recoverable. */
export async function createMcpToken(
  familyId: string,
  userId: string,
  options: CreateMcpTokenOptions = {},
): Promise<{ id: string; plaintext: string; summary: McpTokenSummary }> {
  const registry = await ensureRegistry();
  const id = randomUUID();
  const { plaintext, hash, prefix } = generateMcpToken();
  const createdAt = new Date().toISOString();
  const scopes = normalizeScopes(options.scopes ?? ['read', 'write']);
  const allowPrivate = options.allowPrivate ?? true;
  const name = options.name?.trim() ? options.name.trim() : null;
  const expiresAt = options.expiresAt ?? null;

  await registry.execute({
    sql: `INSERT INTO mcp_tokens
            (id, family_id, user_id, name, token_hash, token_prefix, scopes, allow_private, expires_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [id, familyId, userId, name, hash, prefix, scopes.join(','), allowPrivate ? 1 : 0, expiresAt, createdAt],
  });

  return {
    id,
    plaintext,
    summary: {
      id,
      name,
      scopes,
      allowPrivate,
      tokenPrefix: prefix,
      createdAt,
      lastUsedAt: null,
      expiresAt,
    },
  };
}

/** One user's tokens in the family, newest first. Scoped so it can never list another user's. */
export async function listMcpTokens(familyId: string, userId: string): Promise<McpTokenSummary[]> {
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: `SELECT id, name, token_prefix, scopes, allow_private, created_at, last_used_at, expires_at
          FROM mcp_tokens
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
export async function revokeMcpToken(familyId: string, userId: string, id: string): Promise<boolean> {
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: `UPDATE mcp_tokens SET revoked_at = ?
          WHERE id = ? AND family_id = ? AND user_id = ? AND revoked_at IS NULL`,
    args: [new Date().toISOString(), id, familyId, userId],
  });
  return Number(res.rowsAffected ?? 0) > 0;
}

/**
 * Resolve a presented token to its family + user. Returns null for anything
 * unknown, revoked, expired or malformed — the same null for every case, so
 * there is nothing to probe. The `cl_mcp_` prefix is checked before hashing so
 * a stray JWT never reaches the token table.
 */
export async function resolveMcpToken(
  plaintext: string | null | undefined,
): Promise<ResolvedMcpToken | null> {
  if (!plaintext || !plaintext.startsWith(MCP_TOKEN_PREFIX)) return null;
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: `SELECT id, family_id, user_id, scopes, allow_private, expires_at, revoked_at
          FROM mcp_tokens WHERE token_hash = ? LIMIT 1`,
    args: [hashMcpToken(plaintext)],
  });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  if (row.revoked_at !== null && row.revoked_at !== undefined) return null;
  const expiresAt = row.expires_at == null ? null : String(row.expires_at);
  if (expiresAt !== null && Date.parse(expiresAt) <= Date.now()) return null;
  return {
    id: String(row.id),
    familyId: String(row.family_id),
    userId: String(row.user_id),
    scopes: parseScopes(row.scopes),
    allowPrivate: Number(row.allow_private ?? 1) === 1,
  };
}

/** Record a successful use. Best-effort: a failure here must not fail the call. */
export async function touchMcpToken(id: string): Promise<void> {
  try {
    const registry = await ensureRegistry();
    await registry.execute({
      sql: 'UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?',
      args: [new Date().toISOString(), id],
    });
  } catch {
    // last_used_at is observability, not correctness.
  }
}
