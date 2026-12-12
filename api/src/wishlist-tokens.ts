// wishlist-tokens.ts
// Public wishlist / registry share links: mint, resolve, revoke.
//
// A share link is an opaque bearer credential — `cl_wish_` + 32 random bytes,
// base64url. Only its SHA-256 hash is stored, in the registry `wishlist_shares`
// table, because the table is auth routing (token -> family + list), not
// per-family application data. A presented `GET /api/wish/:token` must resolve
// before any family SQLCipher file is opened, exactly like the MCP and calendar
// tokens. The plaintext is also stored (encrypted) on the list row inside the
// family DB so the owner can copy the full link at any time without
// regenerating it; the registry only ever holds the hash.
//
// SHA-256, not bcrypt: the token is 256 bits of uniform randomness, so there is
// no dictionary to slow down, and verification must be fast on every request.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ensureRegistry } from './namespaces';

/** Fixed prefix so a leaked token is greppable and other credentials are rejected before any DB read. */
export const WISHLIST_TOKEN_PREFIX = 'cl_wish_';

/** How many leading characters of the plaintext are stored for display in listings. */
const PREFIX_DISPLAY_LENGTH = 18;

export interface WishlistShareSummary {
  id: string;
  listId: number;
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ResolvedWishlistShare {
  id: string;
  familyId: string;
  listId: number;
  ownerUserId: string;
}

export function hashWishlistToken(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

/** A fresh plaintext token. The caller returns `plaintext` to the owner and stores only `hash`. */
export function generateWishlistToken(): { plaintext: string; hash: string; prefix: string } {
  const plaintext = WISHLIST_TOKEN_PREFIX + randomBytes(32).toString('base64url');
  return {
    plaintext,
    hash: hashWishlistToken(plaintext),
    prefix: plaintext.slice(0, PREFIX_DISPLAY_LENGTH),
  };
}

/**
 * Revoke every active share for a list. Called before minting a new link
 * (regeneration) and on explicit revocation. Returns how many rows were closed.
 */
export async function revokeWishlistSharesForList(
  familyId: string,
  listId: number,
): Promise<number> {
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: `UPDATE wishlist_shares SET revoked_at = ?
          WHERE family_id = ? AND list_id = ? AND revoked_at IS NULL`,
    args: [new Date().toISOString(), familyId, listId],
  });
  return Number(res.rowsAffected ?? 0);
}

/**
 * Mint and store a share link for a list, revoking any earlier one first.
 * The plaintext is returned once so the route can hand back the full URL; the
 * caller is responsible for persisting it (encrypted) on the list row.
 */
export async function createWishlistShare(options: {
  familyId: string;
  listId: number;
  ownerUserId: string;
}): Promise<{ id: string; plaintext: string; prefix: string }> {
  const registry = await ensureRegistry();
  await revokeWishlistSharesForList(options.familyId, options.listId);
  const id = randomUUID();
  const { plaintext, hash, prefix } = generateWishlistToken();
  await registry.execute({
    sql: `INSERT INTO wishlist_shares
            (id, family_id, list_id, owner_user_id, token_hash, token_prefix, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      options.familyId,
      options.listId,
      options.ownerUserId,
      hash,
      prefix,
      new Date().toISOString(),
    ],
  });
  return { id, plaintext, prefix };
}

/** Record a successful use. Best-effort: a failure here must not fail the read. */
async function touchWishlistShare(id: string): Promise<void> {
  try {
    const registry = await ensureRegistry();
    await registry.execute({
      sql: 'UPDATE wishlist_shares SET last_used_at = ? WHERE id = ?',
      args: [new Date().toISOString(), id],
    });
  } catch {
    // last_used_at is observability, not correctness.
  }
}

/**
 * Resolve a presented link token to its family + list. Returns null for
 * anything unknown, revoked or malformed — the same null for every case, so
 * there is nothing to probe. The `cl_wish_` prefix is checked before hashing so
 * a stray JWT never reaches the token table. Updates `last_used_at`
 * best-effort on success.
 */
export async function resolveWishlistShare(
  plaintext: string | null | undefined,
): Promise<ResolvedWishlistShare | null> {
  if (!plaintext || !plaintext.startsWith(WISHLIST_TOKEN_PREFIX)) return null;
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: `SELECT id, family_id, list_id, owner_user_id, revoked_at
          FROM wishlist_shares WHERE token_hash = ? LIMIT 1`,
    args: [hashWishlistToken(plaintext)],
  });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  if (row.revoked_at !== null && row.revoked_at !== undefined) return null;
  await touchWishlistShare(String(row.id));
  return {
    id: String(row.id),
    familyId: String(row.family_id),
    listId: Number(row.list_id),
    ownerUserId: String(row.owner_user_id),
  };
}
