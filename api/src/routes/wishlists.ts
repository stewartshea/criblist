// routes/wishlists.ts
// Two routers:
//
//   publicWishlistRoutes — GET /api/wish/:token plus claim/unclaim. Mounted at
//   /api/wish, i.e. *outside* /api/v1 and the JWT guard, authenticating
//   exclusively with a SHA-256-hashed `cl_wish_` token in the registry (like
//   /api/cal and /mcp). Guests have no account: they browse a sanitized payload
//   and may claim ("I got this") an item so nobody buys a duplicate.
//
//   wishlistShareRoutes — the authenticated /api/v1 share surface: enable /
//   regenerate / update / revoke a list's public link, and clear a guest claim.
//
// Privacy: the public payload never leaks internal user ids, emails, the claim
// secret hash, or any custom field not attached to the list. A claim's note is
// only returned to the guest who holds that claim's secret.
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { createHash, randomBytes } from 'node:crypto';
import type { AuthEnv } from '../auth';
import type { SqliteFacade } from '../db-core';
import { getFamilyClient } from '../namespaces';
import { baseUrl } from '../mail';
import { recordActivity } from '../activity';
import {
  columnRoleFrom,
  customFieldTypeFrom,
  isoNow,
  listShape,
  normalizeCustomFieldIds,
  normalizeCustomFieldValues,
  subtaskShape,
  taskShape,
} from '../workspace-core';
import {
  createWishlistShare,
  hashWishlistToken,
  resolveWishlistShare,
  revokeWishlistSharesForList,
} from '../wishlist-tokens';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function visible(visibility: unknown, ownerUserId: unknown, userId: string): boolean {
  return visibility === 'family' || ownerUserId === userId;
}

function parseIds(raw: unknown): number[] {
  if (typeof raw !== 'string') return [];
  try {
    return normalizeCustomFieldIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Load a task's full shape (with subtasks) for an authenticated response. */
async function shapedTask(db: SqliteFacade, id: number): Promise<any | null> {
  const res = await db.execute({ sql: 'SELECT * FROM tasks WHERE id = ? LIMIT 1', args: [id] });
  const row = res.rows[0];
  if (!row) return null;
  const subs = await db.execute({
    sql: 'SELECT * FROM subtasks WHERE task_id = ? ORDER BY position, id',
    args: [id],
  });
  return taskShape(row, subs.rows.map((r) => subtaskShape(r)));
}

function claimSecretHashes(header: string | undefined | null): Set<string> {
  const out = new Set<string>();
  if (!header) return out;
  for (const raw of header.split(',')) {
    const secret = raw.trim();
    if (secret) out.add(hashWishlistToken(secret));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Authenticated share surface (/api/v1/lists/:id/share, /api/v1/tasks/:id/claim)
// ---------------------------------------------------------------------------
const wishlistShareRoutes = new Hono<AuthEnv>();

const shareSettingsSchema = z.object({
  description: z.string().max(4000).nullish(),
  allowClaims: z.boolean().optional(),
  hideClaims: z.boolean().optional(),
});

const shareEnableSchema = shareSettingsSchema.extend({
  regenerate: z.boolean().optional(),
});

// POST /lists/:id/share — enable (or regenerate) a public link.
wishlistShareRoutes.post(
  '/lists/:id{[0-9]+}/share',
  zValidator('json', shareEnableSchema),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const familyId = c.get('familyId');
    const id = Number(c.req.param('id'));
    const res = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ? LIMIT 1', args: [id] });
    const list = res.rows[0] as any;
    if (!list || !visible(list.visibility, list.owner_user_id, userId)) {
      return c.json({ error: 'List not found' }, 404);
    }

    const body = c.req.valid('json');
    const now = isoNow();
    const existingToken = list.public_share_token ? String(list.public_share_token) : null;
    const minting = body.regenerate === true || existingToken === null;

    let plaintext = existingToken;
    if (minting) {
      const minted = await createWishlistShare({
        familyId,
        listId: id,
        ownerUserId: String(list.owner_user_id),
      });
      plaintext = minted.plaintext;
    }

    const allowClaims = body.allowClaims ?? Number(list.public_allow_claims ?? 1) === 1;
    const hideClaims = body.hideClaims ?? Number(list.public_hide_claims ?? 0) === 1;
    const description =
      body.description !== undefined ? (body.description ?? null) : (list.description ?? null);
    const sharedAt = minting ? now : (list.public_shared_at ?? now);

    await db.execute({
      sql: `UPDATE lists
              SET public_share_token = ?, public_allow_claims = ?, public_hide_claims = ?,
                  public_shared_at = ?, description = ?, updated_at = ?
            WHERE id = ?`,
      args: [plaintext, allowClaims ? 1 : 0, hideClaims ? 1 : 0, sharedAt, description, now, id],
    });

    await recordActivity(db, {
      actorUserId: userId,
      action: minting
        ? existingToken
          ? 'list.share_link_regenerated'
          : 'list.share_link_enabled'
        : 'list.share_settings_updated',
      entityType: 'list',
      entityId: id,
      summary: minting
        ? existingToken
          ? `regenerated the public link for “${list.title}”`
          : `turned on a public link for “${list.title}”`
        : `updated the public link settings for “${list.title}”`,
      visibility: list.visibility === 'private' ? 'private' : 'family',
      ownerUserId: String(list.owner_user_id),
      metadata: { title: list.title, allowClaims, hideClaims },
    });

    const fresh = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ?', args: [id] });
    return c.json({
      list: listShape(fresh.rows[0]),
      shareUrl: `${baseUrl()}/w/${plaintext}`,
    });
  },
);

// PATCH /lists/:id/share — update the welcome note and claim settings.
wishlistShareRoutes.patch(
  '/lists/:id{[0-9]+}/share',
  zValidator('json', shareSettingsSchema),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const id = Number(c.req.param('id'));
    const res = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ? LIMIT 1', args: [id] });
    const list = res.rows[0] as any;
    if (!list || !visible(list.visibility, list.owner_user_id, userId)) {
      return c.json({ error: 'List not found' }, 404);
    }

    const body = c.req.valid('json');
    const sets: string[] = [];
    const args: unknown[] = [];
    const set = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      args.push(value);
    };
    if (body.description !== undefined) set('description', body.description ?? null);
    if (body.allowClaims !== undefined) set('public_allow_claims', body.allowClaims ? 1 : 0);
    if (body.hideClaims !== undefined) set('public_hide_claims', body.hideClaims ? 1 : 0);
    if (sets.length > 0) {
      set('updated_at', isoNow());
      args.push(id);
      await db.execute({ sql: `UPDATE lists SET ${sets.join(', ')} WHERE id = ?`, args });
      await recordActivity(db, {
        actorUserId: userId,
        action: 'list.share_settings_updated',
        entityType: 'list',
        entityId: id,
        summary: `updated the public link settings for “${list.title}”`,
        visibility: list.visibility === 'private' ? 'private' : 'family',
        ownerUserId: String(list.owner_user_id),
        metadata: { title: list.title },
      });
    }
    const fresh = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ?', args: [id] });
    return c.json({ list: listShape(fresh.rows[0]) });
  },
);

// DELETE /lists/:id/share — revoke the public link.
wishlistShareRoutes.delete('/lists/:id{[0-9]+}/share', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const familyId = c.get('familyId');
  const id = Number(c.req.param('id'));
  const res = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ? LIMIT 1', args: [id] });
  const list = res.rows[0] as any;
  if (!list || !visible(list.visibility, list.owner_user_id, userId)) {
    return c.json({ error: 'List not found' }, 404);
  }

  await revokeWishlistSharesForList(familyId, id);
  await db.execute({
    sql: `UPDATE lists
            SET public_share_token = NULL, public_shared_at = NULL, updated_at = ?
          WHERE id = ?`,
    args: [isoNow(), id],
  });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'list.share_link_revoked',
    entityType: 'list',
    entityId: id,
    summary: `turned off the public link for “${list.title}”`,
    visibility: list.visibility === 'private' ? 'private' : 'family',
    ownerUserId: String(list.owner_user_id),
    metadata: { title: list.title },
  });
  const fresh = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ?', args: [id] });
  return c.json({ list: listShape(fresh.rows[0]) });
});

// DELETE /tasks/:id/claim — the owner/family clears a guest's claim.
wishlistShareRoutes.delete('/tasks/:id{[0-9]+}/claim', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const id = Number(c.req.param('id'));
  const res = await db.execute({ sql: 'SELECT * FROM tasks WHERE id = ? LIMIT 1', args: [id] });
  const task = res.rows[0] as any;
  if (!task || !visible(task.visibility, task.owner_user_id, userId)) {
    return c.json({ error: 'Task not found' }, 404);
  }

  await db.execute({
    sql: `UPDATE tasks
            SET claimed_at = NULL, claimed_by_name = NULL, claimed_note = NULL,
                claim_secret_hash = NULL, updated_at = ?
          WHERE id = ?`,
    args: [isoNow(), id],
  });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'task.claim_cleared',
    entityType: 'task',
    entityId: id,
    summary: `cleared the guest claim on “${task.title}”`,
    visibility: task.visibility === 'private' ? 'private' : 'family',
    ownerUserId: String(task.owner_user_id),
    metadata: { title: task.title },
  });
  return c.json({ task: await shapedTask(db, id) });
});

// ---------------------------------------------------------------------------
// Public guest surface (/api/wish/:token) — no JWT; hashed token auth
// ---------------------------------------------------------------------------
const publicWishlistRoutes = new Hono();

interface PublicListContext {
  db: SqliteFacade;
  list: any;
  token: string;
}

/**
 * Resolve a presented link token to a live, publicly shared list. Returns null
 * (with no distinguishing detail) for anything unknown, revoked, deleted,
 * archived, or regenerated — so a stale link cannot be probed.
 */
async function resolvePublicList(token: string | undefined): Promise<PublicListContext | null> {
  if (!token) return null;
  const resolved = await resolveWishlistShare(token);
  if (!resolved) return null;
  let db: SqliteFacade;
  try {
    db = getFamilyClient(resolved.familyId);
  } catch {
    return null;
  }
  const res = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ? LIMIT 1', args: [resolved.listId] });
  const list = res.rows[0] as any;
  if (!list) return null;
  if (list.deleted_at !== null && list.deleted_at !== undefined) return null;
  if (list.archived_at !== null && list.archived_at !== undefined) return null;
  // The stored plaintext token is the source of truth: a regenerated link whose
  // registry row has not yet been swept still fails here.
  if (String(list.public_share_token ?? '') !== token) return null;
  return { db, list, token };
}

/** The sanitized guest view of one task. Never leaks internal identifiers. */
function publicTaskShape(row: any, subtasks: any[], secretHashes: Set<string>): Record<string, unknown> {
  const claimHash = row.claim_secret_hash == null ? null : String(row.claim_secret_hash);
  const mine = claimHash !== null && secretHashes.has(claimHash);
  return {
    id: Number(row.id),
    title: String(row.title),
    notes: row.notes ?? null,
    priority: row.priority ?? 'normal',
    dueDate: row.due_date ?? null,
    labels: (() => {
      try {
        const parsed = JSON.parse(String(row.labels_json ?? '[]'));
        return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
      } catch {
        return [];
      }
    })(),
    columnId: row.column_id == null ? null : Number(row.column_id),
    position: Number(row.position ?? 0),
    completed: Number(row.completed) === 1,
    customFields: normalizeCustomFieldValues(
      (() => {
        try {
          return JSON.parse(String(row.custom_fields_json ?? '{}'));
        } catch {
          return {};
        }
      })(),
    ),
    subtasks: subtasks.map((s) => subtaskShape(s)),
    claimed: row.claimed_at !== null && row.claimed_at !== undefined,
    claimedAt: row.claimed_at ?? null,
    claimedByName: row.claimed_by_name ?? null,
    claimedByMe: mine,
    // The note is private to the guest who made the claim.
    claimedNote: mine ? (row.claimed_note ?? null) : null,
  };
}

async function buildPublicPayload(ctx: PublicListContext, secretHashes: Set<string>) {
  const { db, list } = ctx;
  const listId = Number(list.id);

  const attachedIds = parseIds(list.custom_field_ids_json);
  const attachedSet = new Set(attachedIds);
  let customFields: Array<{ id: number; key: string; name: string; fieldType: string }> = [];
  if (attachedIds.length > 0) {
    const placeholders = attachedIds.map(() => '?').join(',');
    const fieldRes = await db.execute({
      sql: `SELECT * FROM custom_fields WHERE id IN (${placeholders})`,
      args: attachedIds,
    });
    const byId = new Map(fieldRes.rows.map((r: any) => [Number(r.id), r]));
    customFields = attachedIds
      .map((fid) => byId.get(fid))
      .filter(Boolean)
      .map((r: any) => ({
        id: Number(r.id),
        key: String(r.key),
        name: String(r.name),
        fieldType: customFieldTypeFrom(r.field_type),
      }));
  }
  const visibleFieldIds = new Set(customFields.map((f) => f.id));

  const columns = (
    await db.execute({
      sql: 'SELECT * FROM board_columns WHERE list_id = ? ORDER BY position, id',
      args: [listId],
    })
  ).rows.map((r: any) => ({
    id: Number(r.id),
    title: String(r.title),
    role: columnRoleFrom(r.role),
    position: Number(r.position ?? 0),
  }));

  const taskRows = (
    await db.execute({
      sql: 'SELECT * FROM tasks WHERE list_id = ? ORDER BY position, id',
      args: [listId],
    })
  ).rows as any[];

  const subtasksByTask = new Map<number, any[]>();
  if (taskRows.length > 0) {
    const ids = taskRows.map((t) => Number(t.id));
    const placeholders = ids.map(() => '?').join(',');
    const subRes = await db.execute({
      sql: `SELECT * FROM subtasks WHERE task_id IN (${placeholders}) ORDER BY position, id`,
      args: ids,
    });
    for (const row of subRes.rows as any[]) {
      const tid = Number(row.task_id);
      const arr = subtasksByTask.get(tid) ?? [];
      arr.push(row);
      subtasksByTask.set(tid, arr);
    }
  }

  const tasks: Array<Record<string, unknown>> = taskRows.map((row) => {
    const shaped = publicTaskShape(row, subtasksByTask.get(Number(row.id)) ?? [], secretHashes);
    // Never expose a custom field value for a field not attached to the list.
    const filtered: Record<string, string | number | boolean | null> = {};
    for (const [k, v] of Object.entries(shaped.customFields as Record<string, any>)) {
      if (visibleFieldIds.has(Number(k))) filtered[k] = v;
    }
    return { ...shaped, customFields: filtered };
  });

  const ownerRes = await db.execute({
    sql: 'SELECT first_name FROM users WHERE id = ? LIMIT 1',
    args: [String(list.owner_user_id)],
  });
  const ownerFirstName =
    ownerRes.rows[0] && (ownerRes.rows[0] as any).first_name
      ? String((ownerRes.rows[0] as any).first_name)
      : null;

  const claimedCount = tasks.filter((t) => t.claimed).length;

  return {
    wishlist: {
      title: String(list.title),
      description: list.description ?? null,
      icon: list.icon ?? null,
      color: list.color ?? null,
      ownerFirstName,
      allowClaims: Number(list.public_allow_claims ?? 1) === 1,
      hideClaims: Number(list.public_hide_claims ?? 0) === 1,
      sharedAt: list.public_shared_at ?? null,
      columns,
      customFields,
      availableCount: tasks.length - claimedCount,
      claimedCount,
      tasks,
    },
  };
}

publicWishlistRoutes.get('/:token', async (c) => {
  const token = c.req.param('token');
  const ctx = await resolvePublicList(token);
  if (!ctx) return c.json({ error: 'This wishlist link is not available' }, 404);
  const secretHashes = claimSecretHashes(c.req.header('X-Claim-Secrets'));
  return c.json(await buildPublicPayload(ctx, secretHashes));
});

const claimSchema = z.object({
  name: z.string().trim().max(80).nullish(),
  note: z.string().trim().max(280).nullish(),
});

publicWishlistRoutes.post(
  '/:token/tasks/:taskId{[0-9]+}/claim',
  zValidator('json', claimSchema),
  async (c) => {
    const token = c.req.param('token');
    const ctx = await resolvePublicList(token);
    if (!ctx) return c.json({ error: 'This wishlist link is not available' }, 404);
    const { db, list } = ctx;

    if (Number(list.public_allow_claims ?? 1) !== 1) {
      return c.json({ error: 'This wishlist is not accepting claims' }, 400);
    }

    const taskId = Number(c.req.param('taskId'));
    const taskRes = await db.execute({
      sql: 'SELECT * FROM tasks WHERE id = ? AND list_id = ? LIMIT 1',
      args: [taskId, Number(list.id)],
    });
    const task = taskRes.rows[0] as any;
    if (!task) return c.json({ error: 'Item not found' }, 404);
    if (task.claimed_at !== null && task.claimed_at !== undefined) {
      return c.json({ error: 'This item has already been claimed' }, 409);
    }

    const body = c.req.valid('json');
    const name = body.name?.trim() ? body.name.trim() : null;
    const note = body.note?.trim() ? body.note.trim() : null;
    const claimSecret = randomBytes(24).toString('base64url');
    const hash = createHash('sha256').update(claimSecret, 'utf8').digest('hex');
    const now = isoNow();

    // The guard on `claimed_at IS NULL` makes the claim atomic: two guests
    // racing for the last item cannot both win.
    const updated = await db.execute({
      sql: `UPDATE tasks
              SET claimed_at = ?, claimed_by_name = ?, claimed_note = ?, claim_secret_hash = ?, updated_at = ?
            WHERE id = ? AND claimed_at IS NULL`,
      args: [now, name, note, hash, now, taskId],
    });
    if (Number(updated.rowsAffected ?? 0) === 0) {
      return c.json({ error: 'This item has already been claimed' }, 409);
    }

    const fresh = await db.execute({ sql: 'SELECT * FROM tasks WHERE id = ? LIMIT 1', args: [taskId] });
    const subs = await db.execute({
      sql: 'SELECT * FROM subtasks WHERE task_id = ? ORDER BY position, id',
      args: [taskId],
    });
    const secretHashes = new Set([hash]);
    return c.json({
      task: publicTaskShape(fresh.rows[0], subs.rows, secretHashes),
      claimSecret,
    });
  },
);

publicWishlistRoutes.post(
  '/:token/tasks/:taskId{[0-9]+}/unclaim',
  zValidator('json', z.object({ claimSecret: z.string().min(1).max(200) })),
  async (c) => {
    const token = c.req.param('token');
    const ctx = await resolvePublicList(token);
    if (!ctx) return c.json({ error: 'This wishlist link is not available' }, 404);
    const { db, list } = ctx;

    const taskId = Number(c.req.param('taskId'));
    const taskRes = await db.execute({
      sql: 'SELECT * FROM tasks WHERE id = ? AND list_id = ? LIMIT 1',
      args: [taskId, Number(list.id)],
    });
    const task = taskRes.rows[0] as any;
    if (!task) return c.json({ error: 'Item not found' }, 404);
    if (task.claim_secret_hash === null || task.claim_secret_hash === undefined) {
      return c.json({ error: 'This item is not claimed' }, 400);
    }
    const presented = c.req.valid('json').claimSecret;
    if (hashWishlistToken(presented) !== String(task.claim_secret_hash)) {
      return c.json({ error: 'That claim could not be verified' }, 403);
    }

    await db.execute({
      sql: `UPDATE tasks
              SET claimed_at = NULL, claimed_by_name = NULL, claimed_note = NULL,
                  claim_secret_hash = NULL, updated_at = ?
            WHERE id = ?`,
      args: [isoNow(), taskId],
    });
    const fresh = await db.execute({ sql: 'SELECT * FROM tasks WHERE id = ? LIMIT 1', args: [taskId] });
    const subs = await db.execute({
      sql: 'SELECT * FROM subtasks WHERE task_id = ? ORDER BY position, id',
      args: [taskId],
    });
    return c.json({ task: publicTaskShape(fresh.rows[0], subs.rows, new Set()) });
  },
);

export { publicWishlistRoutes, wishlistShareRoutes };
