// activity.ts
// The family activity stream: an append-only log of who changed what.
//
// Every significant workspace change writes one row here — the actor, the verb,
// the target, a short human sentence, and a little structured metadata. The
// stream is what makes a shared family workspace auditable after the fact:
// "who deleted that list?", "when did this task get completed?", "did anyone
// change the retention window?".
//
// Two deliberate properties:
//
//   - The row is a snapshot. It carries the target's title and privacy at write
//     time, so an event outlives the item it describes (a purged project still
//     has a "permanently deleted" entry). Nothing here joins back to `projects`
//     or `tasks` to render.
//   - Writes are best-effort. A failed append is logged, never surfaced, so the
//     audit trail can never block the workspace change that produced it.
//
// Privacy uses the same predicate as the rest of the API: a member reads
// `visibility = 'family' OR owner_user_id = <userId>`. When an item's sharing
// changes, syncActivityVisibility rewrites its earlier rows so a title that was
// once family-visible does not leak after the item is made private.
import type { SqliteFacade } from './db-core';
import { log } from './logger';
import { isoNow } from './workspace-core';

/** How long an event is kept before the maintenance sweep removes it. */
export const ACTIVITY_RETENTION_DAYS = 365;
export const DEFAULT_ACTIVITY_PAGE_SIZE = 50;
export const MAX_ACTIVITY_PAGE_SIZE = 200;

export type ActivityEntityType =
  | 'project'
  | 'list'
  | 'column'
  | 'task'
  | 'subtask'
  | 'template'
  | 'member'
  | 'invitation'
  | 'household'
  | 'family'
  | 'calendar';

export type ActivityVisibility = 'private' | 'family';

export interface ActivityEvent {
  id: number;
  actorUserId: string;
  actorName: string;
  /** A dotted verb, e.g. `task.completed`, `project.archived`. */
  action: string;
  entityType: ActivityEntityType;
  entityId: string | null;
  /** A verb phrase without the actor: "completed the task “Buy milk”". */
  summary: string;
  metadata: Record<string, unknown>;
  visibility: ActivityVisibility;
  createdAt: string;
}

export interface RecordActivityInput {
  actorUserId: string;
  action: string;
  entityType: ActivityEntityType;
  entityId?: number | string | null;
  summary: string;
  visibility?: ActivityVisibility;
  /** Defaults to the actor; the target's owner for a private item. */
  ownerUserId?: string | null;
  metadata?: Record<string, unknown>;
  /** Pass the actor's name to skip a lookup when the caller already has it. */
  actorName?: string;
}

export interface ListActivityOptions {
  limit?: number | null;
  /** Keyset cursor: return events with an id strictly below this. */
  before?: number | null;
  entityType?: ActivityEntityType | null;
  action?: string | null;
  actorUserId?: string | null;
}

export interface ActivityPage {
  events: ActivityEvent[];
  /** The id to pass as `before` for the next page, or null at the end. */
  nextCursor: number | null;
  hasMore: boolean;
}

function asVisibility(value: unknown): ActivityVisibility {
  return value === 'private' ? 'private' : 'family';
}

/** A user's display name, or "Someone" when the account is unknown. */
export async function userDisplayName(db: SqliteFacade, userId: string): Promise<string> {
  const res = await db.execute({
    sql: 'SELECT first_name, last_name FROM users WHERE id = ? LIMIT 1',
    args: [userId],
  });
  const row = res.rows[0] as { first_name?: string; last_name?: string } | undefined;
  if (!row) return 'Someone';
  const name = [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
  return name || 'Someone';
}

function eventShape(row: any): ActivityEvent {
  let metadata: Record<string, unknown> = {};
  if (row.metadata_json) {
    try {
      metadata = JSON.parse(String(row.metadata_json));
    } catch {
      metadata = {};
    }
  }
  return {
    id: Number(row.id),
    actorUserId: String(row.actor_user_id),
    actorName: String(row.actor_name),
    action: String(row.action),
    entityType: String(row.entity_type) as ActivityEntityType,
    entityId: row.entity_id === null || row.entity_id === undefined ? null : String(row.entity_id),
    summary: String(row.summary),
    metadata,
    visibility: asVisibility(row.visibility),
    createdAt: String(row.created_at),
  };
}

/**
 * Append one event. Never throws: the workspace change has already happened, so
 * a failed audit write is a logged problem, not a 500 for the caller.
 */
export async function recordActivity(db: SqliteFacade, input: RecordActivityInput): Promise<void> {
  try {
    const actorName = input.actorName ?? (await userDisplayName(db, input.actorUserId));
    await db.execute({
      sql: `INSERT INTO activity_events
              (actor_user_id, actor_name, action, entity_type, entity_id, summary, metadata_json, visibility, owner_user_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        input.actorUserId,
        actorName,
        input.action,
        input.entityType,
        input.entityId === null || input.entityId === undefined ? null : String(input.entityId),
        input.summary,
        JSON.stringify(input.metadata ?? {}),
        asVisibility(input.visibility),
        input.ownerUserId ?? input.actorUserId,
        isoNow(),
      ],
    });
  } catch (error) {
    log.error('activity event could not be recorded', {
      event: 'activity_record_failed',
      action: input.action,
      entityType: input.entityType,
      err: error,
    });
  }
}

/**
 * Re-apply an item's privacy to every event already recorded about it. Called
 * when a project/list/task changes visibility, so a title that was visible to
 * the family does not stay visible after the item is made private.
 */
export async function syncActivityVisibility(
  db: SqliteFacade,
  entityType: ActivityEntityType,
  entityId: number | string,
  visibility: ActivityVisibility,
  ownerUserId: string,
): Promise<void> {
  try {
    await db.execute({
      sql: 'UPDATE activity_events SET visibility = ?, owner_user_id = ? WHERE entity_type = ? AND entity_id = ?',
      args: [visibility, ownerUserId, entityType, String(entityId)],
    });
  } catch (error) {
    log.error('activity visibility could not be synced', {
      event: 'activity_sync_failed',
      entityType,
      err: error,
    });
  }
}

/** Delete events older than the retention window. Returns how many went. */
export async function pruneActivity(
  db: SqliteFacade,
  retentionDays = ACTIVITY_RETENTION_DAYS,
): Promise<number> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const res = await db.execute({
    sql: 'DELETE FROM activity_events WHERE created_at < ?',
    args: [cutoff],
  });
  return res.rowsAffected;
}

/**
 * One page of the stream a user may see, newest first. Prunes first so a view
 * never shows an event past its retention window.
 */
export async function listActivity(
  db: SqliteFacade,
  userId: string,
  options: ListActivityOptions = {},
): Promise<ActivityPage> {
  await pruneActivity(db);

  const requested = Number(options.limit ?? DEFAULT_ACTIVITY_PAGE_SIZE);
  const limit = Math.min(
    MAX_ACTIVITY_PAGE_SIZE,
    Math.max(1, Number.isFinite(requested) ? Math.trunc(requested) : DEFAULT_ACTIVITY_PAGE_SIZE),
  );

  const where = ["(visibility = 'family' OR owner_user_id = ?)"];
  const args: unknown[] = [userId];
  if (options.entityType) {
    where.push('entity_type = ?');
    args.push(options.entityType);
  }
  if (options.action) {
    where.push('action = ?');
    args.push(options.action);
  }
  if (options.actorUserId) {
    where.push('actor_user_id = ?');
    args.push(options.actorUserId);
  }
  if (options.before !== null && options.before !== undefined && Number.isFinite(options.before)) {
    where.push('id < ?');
    args.push(Math.trunc(options.before));
  }

  const res = await db.execute({
    sql: `SELECT * FROM activity_events WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`,
    args: [...args, limit + 1],
  });
  const rows = res.rows as any[];
  const hasMore = rows.length > limit;
  const events = rows.slice(0, limit).map(eventShape);
  return {
    events,
    nextCursor: hasMore ? events.at(-1)?.id ?? null : null,
    hasMore,
  };
}
