// routes/calendars.ts
// Two routers:
//
//   publicCalendarRoutes — GET /api/cal/:token.ics, the outbound ICS
//   subscription. Mounted at /api/cal, i.e. *outside* /api/v1 and the JWT guard,
//   authenticating exclusively with a SHA-256-hashed `cl_cal_` token in the
//   registry (like /mcp).
//
//   calendarRoutes — the authenticated /api/v1/calendars surface: manage
//   outbound tokens and inbound feeds, trigger syncs, read the unified calendar
//   range, and set the household timezone.
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { AuthEnv } from '../auth';
import type { SqliteFacade } from '../db-core';
import { ensureRegistry, getFamilyClient } from '../namespaces';
import { baseUrl } from '../mail';
import { recordActivity } from '../activity';
import {
  CALENDAR_TOKEN_PREFIX,
  createCalendarToken,
  listCalendarTokens,
  resolveCalendarToken,
  revokeCalendarToken,
} from '../calendar-tokens';
import { serializeTasksToIcs } from '../calendar-ics';
import { isValidTimezone } from '../calendar-ics';
import { validateCalendarUrl, CalendarFetchError } from '../calendar-fetch';
import {
  MANUAL_SYNC_COOLDOWN_MS,
  MAX_EVENT_RANGE_DAYS,
  MAX_FEEDS_PER_USER,
  getHouseholdTimezone,
  initialFeedSync,
  listVisibleFeeds,
  queryCalendarRange,
  setHouseholdTimezone,
  type InitialSyncOutcome,
} from '../calendar-sync';

const SHARE_MODE = z.enum(['private', 'busy_only', 'family']);
const SCOPE = z.enum(['all', 'family', 'assigned']);
const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a YYYY-MM-DD date');

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

// ---------------------------------------------------------------------------
// Public outbound ICS feed (no JWT; hashed token auth)
// ---------------------------------------------------------------------------
const publicCalendarRoutes = new Hono();

publicCalendarRoutes.get('/:token', async (c) => {
  let token = c.req.param('token');
  if (token.endsWith('.ics')) token = token.slice(0, -'.ics'.length);

  const resolved = await resolveCalendarToken(token);
  if (!resolved) return c.text('Not found', 404);

  let db;
  try {
    db = getFamilyClient(resolved.familyId);
  } catch {
    return c.text('Not found', 404);
  }

  const where: string[] = ['t.due_date IS NOT NULL'];
  const args: unknown[] = [];
  if (resolved.scope === 'family') {
    where.push("t.visibility = 'family'");
  } else {
    where.push("(t.visibility = 'family' OR t.owner_user_id = ?)");
    args.push(resolved.userId);
    if (resolved.scope === 'assigned') {
      where.push('t.assigned_to_user_id = ?');
      args.push(resolved.userId);
    }
  }
  if (!resolved.includeCompleted) where.push('t.completed = 0');

  const res = await db.execute({
    sql: `SELECT t.id, t.title, t.notes, t.due_date, t.priority, t.visibility, t.completed,
                 t.created_at, t.updated_at,
                 COALESCE(l.title, p.title) AS container_title
          FROM tasks t
          LEFT JOIN lists l ON l.id = t.list_id AND (l.visibility = 'family' OR l.owner_user_id = ?)
          LEFT JOIN projects p ON p.id = t.project_id AND (p.visibility = 'family' OR p.owner_user_id = ?)
          WHERE ${where.join(' AND ')}
            AND (t.list_id IS NULL OR t.list_id IN (
                  SELECT id FROM lists
                  WHERE deleted_at IS NULL AND archived_at IS NULL
                    AND (visibility = 'family' OR owner_user_id = ?)
                    AND (project_id IS NULL OR project_id IN (
                      SELECT id FROM projects
                      WHERE deleted_at IS NULL AND archived_at IS NULL
                        AND (visibility = 'family' OR owner_user_id = ?)
                    ))
                ))
            AND (t.project_id IS NULL OR t.project_id IN (
                  SELECT id FROM projects
                  WHERE deleted_at IS NULL AND archived_at IS NULL
                    AND (visibility = 'family' OR owner_user_id = ?)
                ))
          ORDER BY t.due_date, t.position, t.id`,
    args: [resolved.userId, resolved.userId, ...args, resolved.userId, resolved.userId, resolved.userId],
  });

  const tasks = (res.rows as Record<string, unknown>[]).map((row) => ({
    id: Number(row.id),
    title: String(row.title),
    notes: row.notes == null ? null : String(row.notes),
    dueDate: String(row.due_date),
    priority: row.priority == null ? null : String(row.priority),
    visibility: row.visibility == null ? null : String(row.visibility),
    completed: Number(row.completed) === 1,
    createdAt: row.created_at == null ? null : String(row.created_at),
    updatedAt: row.updated_at == null ? null : String(row.updated_at),
    containerTitle: row.container_title == null ? null : String(row.container_title),
  }));

  const registry = await ensureRegistry();
  const fam = await registry.execute({
    sql: 'SELECT name FROM families WHERE family_id = ? LIMIT 1',
    args: [resolved.familyId],
  });
  const familyName = String((fam.rows[0] as { name?: unknown } | undefined)?.name ?? 'Family');

  const ics = serializeTasksToIcs(tasks, { calendarName: `CribList — ${familyName}` });
  return c.body(ics, 200, {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Cache-Control': 'private, max-age=300',
  });
});

// ---------------------------------------------------------------------------
// Authenticated surface (/api/v1/calendars, under the JWT guard)
// ---------------------------------------------------------------------------
const calendarRoutes = new Hono<AuthEnv>();

// Manual-sync cooldown, keyed by feed id. Skipped in tests and when forced.
const manualSyncAt = new Map<number, number>();

function manualSyncAllowed(feedId: number, force: boolean): boolean {
  if (force || process.env.NODE_ENV === 'test') return true;
  const last = manualSyncAt.get(feedId) ?? 0;
  if (Date.now() - last < MANUAL_SYNC_COOLDOWN_MS) return false;
  manualSyncAt.set(feedId, Date.now());
  return true;
}

function currentMonthRange(now: Date): { from: string; to: string } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const from = `${year}-${pad2(month + 1)}-01`;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const to = `${year}-${pad2(month + 1)}-${pad2(lastDay)}`;
  return { from, to };
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function feedCount(db: SqliteFacade, userId: string): Promise<number> {
  return db
    .execute({ sql: 'SELECT COUNT(*) AS n FROM calendar_feeds WHERE owner_user_id = ?', args: [userId] })
    .then((res) => Number((res.rows[0] as { n?: unknown } | undefined)?.n ?? 0));
}

/**
 * The wire shape every sync-bearing response uses. `pending` means the sync is
 * still running in the background (the request returned before the client
 * timeout) — neither success nor failure yet.
 */
function syncShape(outcome: InitialSyncOutcome): {
  ok: boolean;
  pending: boolean;
  eventCount: number;
  error: string | null;
} {
  if (outcome.pending) return { ok: false, pending: true, eventCount: 0, error: null };
  return {
    ok: outcome.result?.ok ?? false,
    pending: false,
    eventCount: outcome.result?.eventCount ?? 0,
    error: outcome.result?.ok ? null : outcome.result?.error ?? 'Sync failed',
  };
}

// ── Outbound tokens ─────────────────────────────────────────────────────────
calendarRoutes.get('/tokens', async (c) => {
  const tokens = await listCalendarTokens(c.get('familyId'), c.get('userId'));
  return c.json({ tokens });
});

calendarRoutes.post(
  '/tokens',
  zValidator(
    'json',
    z.object({
      name: z.string().trim().min(1).max(60).nullish(),
      scope: SCOPE.optional(),
      includeCompleted: z.boolean().optional(),
    }),
  ),
  async (c) => {
    const body = c.req.valid('json');
    const { id, plaintext, summary } = await createCalendarToken(c.get('familyId'), c.get('userId'), {
      name: body.name ?? null,
      scope: body.scope,
      includeCompleted: body.includeCompleted,
    });
    c.get('log').info('calendar token created', {
      event: 'calendar_token_created',
      tokenId: id,
      familyId: c.get('familyId'),
      userId: c.get('userId'),
    });
    return c.json(
      { token: plaintext, feedUrl: `${baseUrl()}/api/cal/${plaintext}.ics`, calendarToken: summary },
      201,
    );
  },
);

calendarRoutes.delete('/tokens/:id', async (c) => {
  const id = c.req.param('id');
  const removed = await revokeCalendarToken(c.get('familyId'), c.get('userId'), id);
  if (!removed) return c.json({ error: 'Token not found' }, 404);
  c.get('log').info('calendar token revoked', {
    event: 'calendar_token_revoked',
    tokenId: id,
    familyId: c.get('familyId'),
    userId: c.get('userId'),
  });
  return c.json({ message: 'Token revoked' });
});

// ── Inbound feeds ───────────────────────────────────────────────────────────
calendarRoutes.get('/feeds', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const feeds = await listVisibleFeeds(db, userId);
  return c.json({ feeds, timezone: await getHouseholdTimezone(db) });
});

calendarRoutes.post(
  '/feeds',
  zValidator(
    'json',
    z.object({
      name: z.string().trim().min(1).max(120),
      url: z.string().min(1).max(2048),
      color: z.string().max(60).nullish(),
      shareMode: SHARE_MODE.optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const body = c.req.valid('json');

    if ((await feedCount(db, userId)) >= MAX_FEEDS_PER_USER) {
      return c.json({ error: `You can connect at most ${MAX_FEEDS_PER_USER} calendars` }, 400);
    }

    let url: string;
    try {
      url = await validateCalendarUrl(body.url);
    } catch (error) {
      return c.json(
        { error: error instanceof CalendarFetchError ? error.message : 'That calendar URL is not valid' },
        400,
      );
    }

    const now = new Date().toISOString();
    const shareMode = body.shareMode ?? 'busy_only';
    const inserted = await db.execute({
      sql: `INSERT INTO calendar_feeds
              (owner_user_id, name, url, color, share_mode, enabled, consecutive_errors, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)`,
      args: [userId, body.name, url, body.color ?? null, shareMode, now, now],
    });
    const feedId = inserted.lastInsertRowid;

    await recordActivity(db, {
      actorUserId: userId,
      action: 'calendar.feed_added',
      entityType: 'calendar',
      entityId: feedId,
      summary: `connected the calendar “${body.name}”`,
      visibility: shareMode === 'private' ? 'private' : 'family',
      ownerUserId: userId,
      metadata: { name: body.name, shareMode },
    });

    // A slow or very large feed must never hold the response past the client
    // timeout (axios aborts at 15s), which would make a created feed look like
    // a failed add. Wait briefly; if the sync is still running, let it finish
    // in the background and report it as pending so the client can poll the row.
    const outcome = await initialFeedSync(db, Number(feedId));
    const feed = (await listVisibleFeeds(db, userId)).find((f) => f.id === feedId) ?? null;
    return c.json({ feed, sync: syncShape(outcome) }, 201);
  },
);

calendarRoutes.patch(
  '/feeds/:id{[0-9]+}',
  zValidator(
    'json',
    z.object({
      name: z.string().trim().min(1).max(120).optional(),
      url: z.string().min(1).max(2048).optional(),
      color: z.string().max(60).nullish(),
      shareMode: SHARE_MODE.optional(),
      enabled: z.boolean().optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const feedId = Number(c.req.param('id'));

    const existingRes = await db.execute({ sql: 'SELECT * FROM calendar_feeds WHERE id = ? LIMIT 1', args: [feedId] });
    const existing = existingRes.rows[0] as Record<string, unknown> | undefined;
    if (!existing) return c.json({ error: 'Calendar not found' }, 404);
    if (String(existing.owner_user_id) !== userId) return c.json({ error: 'Only the owner can edit this calendar' }, 403);

    const body = c.req.valid('json');
    const sets: string[] = [];
    const args: unknown[] = [];
    const set = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      args.push(value);
    };

    let urlChanged = false;
    if (body.name !== undefined) set('name', body.name);
    if (body.color !== undefined) set('color', body.color ?? null);
    if (body.shareMode !== undefined) set('share_mode', body.shareMode);
    if (body.enabled !== undefined) set('enabled', body.enabled ? 1 : 0);
    if (body.url !== undefined) {
      let url: string;
      try {
        url = await validateCalendarUrl(body.url);
      } catch (error) {
        return c.json(
          { error: error instanceof CalendarFetchError ? error.message : 'That calendar URL is not valid' },
          400,
        );
      }
      urlChanged = url !== String(existing.url);
      if (urlChanged) {
        set('url', url);
        // A new URL invalidates the conditional-GET validators.
        set('etag', null);
        set('last_modified', null);
        set('last_error', null);
        set('consecutive_errors', 0);
      }
    }

    const now = new Date().toISOString();
    set('updated_at', now);
    args.push(feedId);
    await db.execute({ sql: `UPDATE calendar_feeds SET ${sets.join(', ')} WHERE id = ?`, args });

    const shareMode = (body.shareMode ?? String(existing.share_mode)) as string;
    await recordActivity(db, {
      actorUserId: userId,
      action: 'calendar.feed_updated',
      entityType: 'calendar',
      entityId: feedId,
      summary: `updated the calendar “${body.name ?? String(existing.name)}”`,
      visibility: shareMode === 'private' ? 'private' : 'family',
      ownerUserId: userId,
      metadata: { name: body.name ?? String(existing.name), shareMode },
    });

    let sync: ReturnType<typeof syncShape> | undefined;
    if (urlChanged) {
      sync = syncShape(await initialFeedSync(db, feedId));
    }

    const feed = (await listVisibleFeeds(db, userId)).find((f) => f.id === feedId) ?? null;
    return c.json(sync ? { feed, sync } : { feed });
  },
);

calendarRoutes.delete('/feeds/:id{[0-9]+}', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const feedId = Number(c.req.param('id'));

  const existingRes = await db.execute({ sql: 'SELECT * FROM calendar_feeds WHERE id = ? LIMIT 1', args: [feedId] });
  const existing = existingRes.rows[0] as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: 'Calendar not found' }, 404);
  if (String(existing.owner_user_id) !== userId) return c.json({ error: 'Only the owner can remove this calendar' }, 403);

  await db.execute({ sql: 'DELETE FROM calendar_feeds WHERE id = ?', args: [feedId] });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'calendar.feed_removed',
    entityType: 'calendar',
    entityId: feedId,
    summary: `removed the calendar “${String(existing.name)}”`,
    visibility: String(existing.share_mode) === 'private' ? 'private' : 'family',
    ownerUserId: userId,
    metadata: { name: String(existing.name) },
  });
  return c.json({ message: 'Calendar removed' });
});

calendarRoutes.post('/feeds/:id{[0-9]+}/sync', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const feedId = Number(c.req.param('id'));
  const force = c.req.query('force') === '1' || c.req.query('force') === 'true';

  const feeds = await listVisibleFeeds(db, userId);
  const feed = feeds.find((f) => f.id === feedId);
  if (!feed) return c.json({ error: 'Calendar not found' }, 404);

  if (!manualSyncAllowed(feedId, force)) {
    return c.json({ error: 'Please wait a moment before syncing this calendar again' }, 429);
  }

  const result = await initialFeedSync(db, feedId);
  const fresh = (await listVisibleFeeds(db, userId)).find((f) => f.id === feedId) ?? feed;
  return c.json({ feed: fresh, sync: syncShape(result) });
});

calendarRoutes.post('/sync', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const feeds = (await listVisibleFeeds(db, userId)).filter((f) => f.enabled);
  // Start every sync at once and let them share the same short budget, so the
  // response cannot be held past the client timeout by one slow calendar.
  const outcomes = await Promise.all(feeds.map((feed) => initialFeedSync(db, feed.id)));
  const results = feeds.map((feed, i) => {
    const shape = syncShape(outcomes[i]!);
    return { id: feed.id, ok: shape.ok, pending: shape.pending, eventCount: shape.eventCount, error: shape.error };
  });
  return c.json({ synced: results.length, results });
});

// ── Unified range ───────────────────────────────────────────────────────────
calendarRoutes.get('/events', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const query = c.req.query();
  const now = new Date();
  const fallback = currentMonthRange(now);
  const from = query.from ?? fallback.from;
  const to = query.to ?? fallback.to;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return c.json({ error: 'from and to must be YYYY-MM-DD dates' }, 400);
  }
  const span = daysBetween(from, to);
  if (span < 0) return c.json({ error: 'to must be on or after from' }, 400);
  if (span > MAX_EVENT_RANGE_DAYS - 1) {
    return c.json({ error: `The range cannot exceed ${MAX_EVENT_RANGE_DAYS} days` }, 400);
  }

  const range = await queryCalendarRange(db, userId, { from, to });
  return c.json(range);
});

// ── Household timezone setting ──────────────────────────────────────────────
calendarRoutes.patch(
  '/settings',
  zValidator('json', z.object({ timezone: z.string().min(1).max(64) })),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const requested = c.req.valid('json').timezone;
    if (!isValidTimezone(requested)) {
      return c.json({ error: 'That is not a valid IANA timezone' }, 400);
    }
    const timezone = await setHouseholdTimezone(db, requested);
    await recordActivity(db, {
      actorUserId: userId,
      action: 'calendar.settings_updated',
      entityType: 'calendar',
      entityId: null,
      summary: `set the household timezone to ${timezone}`,
      visibility: 'family',
      ownerUserId: userId,
      metadata: { timezone },
    });
    return c.json({ timezone });
  },
);

export { publicCalendarRoutes, calendarRoutes };
export { CALENDAR_TOKEN_PREFIX };
