// trash.ts
// Soft delete and the retention window behind it.
//
// A deleted project or list keeps its row (and, through the parent links, its
// tasks) with `deleted_at` set. The workspace hides it, the trash view lists it,
// and a purge removes it for real once `trash_retention_days` has elapsed.
//
// The retention setting lives on the singleton household row in the family
// namespace, so every member of a family shares one window.
import { NAMESPACE_HOUSEHOLD_ID } from './db-core';
import type { SqliteFacade } from './db-core';
import { ensureRegistry, getFamilyClient } from './namespaces';
import { log } from './logger';
import { isoNow, listShape, projectShape } from './workspace-core';
import { pruneActivity, recordActivity } from './activity';

export const DEFAULT_TRASH_RETENTION_DAYS = 7;
export const MIN_TRASH_RETENTION_DAYS = 1;
export const MAX_TRASH_RETENTION_DAYS = 365;

export type TrashKind = 'project' | 'list';

export interface TrashItem {
  kind: TrashKind;
  id: number;
  title: string;
  visibility: string;
  ownerUserId: string;
  projectId: number | null;
  icon: string | null;
  color: string | null;
  deletedAt: string;
  purgeAt: string;
  daysRemaining: number;
  taskCount: number;
  /** The account that moved it to the trash, when known. */
  deletedByUserId: string | null;
  deletedByName: string | null;
}

export interface ArchivedItem {
  kind: TrashKind;
  id: number;
  title: string;
  visibility: string;
  ownerUserId: string;
  projectId: number | null;
  icon: string | null;
  color: string | null;
  archivedAt: string;
  taskCount: number;
}

export function clampRetentionDays(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_TRASH_RETENTION_DAYS;
  return Math.min(MAX_TRASH_RETENTION_DAYS, Math.max(MIN_TRASH_RETENTION_DAYS, Math.trunc(n)));
}

/** The household's retention window, in days. */
export async function getTrashRetentionDays(db: SqliteFacade): Promise<number> {
  const res = await db.execute({
    sql: 'SELECT trash_retention_days FROM households WHERE id = ? LIMIT 1',
    args: [NAMESPACE_HOUSEHOLD_ID],
  });
  return clampRetentionDays((res.rows[0] as any)?.trash_retention_days);
}

export async function setTrashRetentionDays(db: SqliteFacade, days: number): Promise<number> {
  const next = clampRetentionDays(days);
  await db.execute({
    sql: 'UPDATE households SET trash_retention_days = ?, updated_at = ? WHERE id = ?',
    args: [next, isoNow(), NAMESPACE_HOUSEHOLD_ID],
  });
  return next;
}

function purgeCutoff(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Hard-delete everything whose retention window has passed. Cascades take the
 * nested lists, columns, tasks, and subtasks with each parent.
 */
export async function purgeExpired(
  db: SqliteFacade,
): Promise<{ projects: number; lists: number; retentionDays: number }> {
  const retentionDays = await getTrashRetentionDays(db);
  const cutoff = purgeCutoff(retentionDays);
  const projects = await db.execute({
    sql: 'DELETE FROM projects WHERE deleted_at IS NOT NULL AND deleted_at < ?',
    args: [cutoff],
  });
  const lists = await db.execute({
    sql: 'DELETE FROM lists WHERE deleted_at IS NOT NULL AND deleted_at < ?',
    args: [cutoff],
  });
  if (projects.rowsAffected > 0 || lists.rowsAffected > 0) {
    log.info('trash purge removed expired items', {
      event: 'trash_purge',
      projects: projects.rowsAffected,
      lists: lists.rowsAffected,
      retentionDays,
    });
  }
  // The activity stream has its own (longer) retention; sweeping it here keeps
  // the same boot/interval/on-read schedule that already exists for the trash.
  await pruneActivity(db);
  return { projects: projects.rowsAffected, lists: lists.rowsAffected, retentionDays };
}

/** Purge every provisioned family namespace. Used at boot and on an interval. */
export async function purgeAllFamilies(): Promise<void> {
  const registry = await ensureRegistry();
  const fams = await registry.execute({ sql: 'SELECT family_id FROM families', args: [] });
  for (const row of fams.rows as Array<{ family_id: string }>) {
    try {
      const db = getFamilyClient(row.family_id);
      await purgeExpired(db);
    } catch (error) {
      log.warn('trash purge skipped for family', {
        event: 'trash_purge_skipped',
        familyId: row.family_id,
        err: error,
      });
    }
  }
}

function purgeAtFor(deletedAt: string, retentionDays: number): string {
  return new Date(new Date(deletedAt).getTime() + retentionDays * 24 * 60 * 60 * 1000).toISOString();
}

function daysRemaining(purgeAt: string): number {
  return Math.max(0, Math.ceil((new Date(purgeAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
}

async function taskCountFor(db: SqliteFacade, kind: TrashKind, id: number): Promise<number> {
  const res =
    kind === 'project'
      ? await db.execute({
          sql: `SELECT COUNT(*) AS cnt FROM tasks
                WHERE project_id = ? OR list_id IN (SELECT id FROM lists WHERE project_id = ?)`,
          args: [id, id],
        })
      : await db.execute({ sql: 'SELECT COUNT(*) AS cnt FROM tasks WHERE list_id = ?', args: [id] });
  return Number((res.rows[0] as any)?.cnt ?? 0);
}

function trashItem(
  kind: TrashKind,
  row: any,
  retentionDays: number,
  taskCount: number,
): TrashItem {
  const deletedAt = String(row.deleted_at);
  const purgeAt = purgeAtFor(deletedAt, retentionDays);
  return {
    kind,
    id: Number(row.id),
    title: String(row.title),
    visibility: String(row.visibility),
    ownerUserId: String(row.owner_user_id),
    projectId: row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
    icon: row.icon ?? null,
    color: row.color ?? null,
    deletedAt,
    purgeAt,
    daysRemaining: daysRemaining(purgeAt),
    taskCount,
    deletedByUserId: row.deleted_by_user_id ?? null,
    deletedByName:
      row.deleter_first_name || row.deleter_last_name
        ? [row.deleter_first_name, row.deleter_last_name].filter(Boolean).join(' ')
        : null,
  };
}

/**
 * The deleted containers the user may see, newest first. Purging first means
 * the view never shows an item that is already past its window.
 */
export async function listTrash(
  db: SqliteFacade,
  userId: string,
): Promise<{ items: TrashItem[]; retentionDays: number }> {
  await purgeExpired(db);
  const retentionDays = await getTrashRetentionDays(db);

  const projects = await db.execute({
    sql: `SELECT p.*, u.first_name AS deleter_first_name, u.last_name AS deleter_last_name
          FROM projects p LEFT JOIN users u ON u.id = p.deleted_by_user_id
          WHERE p.deleted_at IS NOT NULL AND (p.visibility = 'family' OR p.owner_user_id = ?)
          ORDER BY p.deleted_at DESC, p.id DESC`,
    args: [userId],
  });
  const lists = await db.execute({
    sql: `SELECT l.*, u.first_name AS deleter_first_name, u.last_name AS deleter_last_name
          FROM lists l LEFT JOIN users u ON u.id = l.deleted_by_user_id
          WHERE l.deleted_at IS NOT NULL AND (l.visibility = 'family' OR l.owner_user_id = ?)
          ORDER BY l.deleted_at DESC, l.id DESC`,
    args: [userId],
  });

  const items: TrashItem[] = [];
  for (const row of projects.rows as any[]) {
    items.push(trashItem('project', row, retentionDays, await taskCountFor(db, 'project', Number(row.id))));
  }
  for (const row of lists.rows as any[]) {
    items.push(trashItem('list', row, retentionDays, await taskCountFor(db, 'list', Number(row.id))));
  }
  items.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : b.id - a.id));
  return { items, retentionDays };
}

/**
 * Archived containers: out of the way, but kept indefinitely and never purged.
 * A list nested under an archived project is represented by the project, so
 * only lists whose project is still active are listed on their own.
 */
export async function listArchived(db: SqliteFacade, userId: string): Promise<ArchivedItem[]> {
  const projects = await db.execute({
    sql: `SELECT * FROM projects
          WHERE archived_at IS NOT NULL AND deleted_at IS NULL
            AND (visibility = 'family' OR owner_user_id = ?)
          ORDER BY archived_at DESC, id DESC`,
    args: [userId],
  });
  const lists = await db.execute({
    sql: `SELECT * FROM lists
          WHERE archived_at IS NOT NULL AND deleted_at IS NULL
            AND (project_id IS NULL OR project_id IN (
                  SELECT id FROM projects WHERE deleted_at IS NULL AND archived_at IS NULL
                ))
            AND (visibility = 'family' OR owner_user_id = ?)
          ORDER BY archived_at DESC, id DESC`,
    args: [userId],
  });

  const items: ArchivedItem[] = [];
  for (const row of projects.rows as any[]) {
    items.push({
      kind: 'project',
      id: Number(row.id),
      title: String(row.title),
      visibility: String(row.visibility),
      ownerUserId: String(row.owner_user_id),
      projectId: null,
      icon: row.icon ?? null,
      color: row.color ?? null,
      archivedAt: String(row.archived_at),
      taskCount: await taskCountFor(db, 'project', Number(row.id)),
    });
  }
  for (const row of lists.rows as any[]) {
    items.push({
      kind: 'list',
      id: Number(row.id),
      title: String(row.title),
      visibility: String(row.visibility),
      ownerUserId: String(row.owner_user_id),
      projectId:
        row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
      icon: row.icon ?? null,
      color: row.color ?? null,
      archivedAt: String(row.archived_at),
      taskCount: await taskCountFor(db, 'list', Number(row.id)),
    });
  }
  items.sort((a, b) => (a.archivedAt < b.archivedAt ? 1 : a.archivedAt > b.archivedAt ? -1 : b.id - a.id));
  return items;
}

/** Move a container to the trash. Returns the row and its purge date. */
export async function softDeleteContainer(
  db: SqliteFacade,
  kind: TrashKind,
  id: number,
  userId: string,
): Promise<{ item: any; purgeAt: string; retentionDays: number } | null> {
  const table = kind === 'project' ? 'projects' : 'lists';
  const existing = await db.execute({ sql: `SELECT * FROM ${table} WHERE id = ? LIMIT 1`, args: [id] });
  const row = existing.rows[0] as any;
  if (!row) return null;
  if (row.visibility !== 'family' && row.owner_user_id !== userId) return null;

  const deletedAt = row.deleted_at ? String(row.deleted_at) : isoNow();
  await db.execute({
    sql: `UPDATE ${table} SET deleted_at = ?, deleted_by_user_id = ?, updated_at = ? WHERE id = ?`,
    args: [deletedAt, userId, isoNow(), id],
  });
  await recordActivity(db, {
    actorUserId: userId,
    action: `${kind}.deleted`,
    entityType: kind,
    entityId: id,
    summary: `moved the ${kind} “${row.title}” to Recently deleted`,
    visibility: row.visibility === 'private' ? 'private' : 'family',
    ownerUserId: String(row.owner_user_id),
    metadata: { title: row.title, kind },
  });
  const retentionDays = await getTrashRetentionDays(db);
  return {
    item: kind === 'project' ? projectShape({ ...row, deleted_at: deletedAt }) : listShape({ ...row, deleted_at: deletedAt }),
    purgeAt: purgeAtFor(deletedAt, retentionDays),
    retentionDays,
  };
}

export async function restoreContainer(
  db: SqliteFacade,
  kind: TrashKind,
  id: number,
  userId: string,
): Promise<{ item: any } | { error: string; status: 404 | 409 }> {
  const table = kind === 'project' ? 'projects' : 'lists';
  const existing = await db.execute({ sql: `SELECT * FROM ${table} WHERE id = ? LIMIT 1`, args: [id] });
  const row = existing.rows[0] as any;
  if (!row || row.deleted_at === null || row.deleted_at === undefined) {
    return { error: `${kind === 'project' ? 'Project' : 'List'} not found in the trash`, status: 404 };
  }
  if (row.visibility !== 'family' && row.owner_user_id !== userId) {
    return { error: `${kind === 'project' ? 'Project' : 'List'} not found in the trash`, status: 404 };
  }

  if (kind === 'list' && row.project_id !== null && row.project_id !== undefined) {
    const parent = await db.execute({
      sql: 'SELECT deleted_at FROM projects WHERE id = ? LIMIT 1',
      args: [Number(row.project_id)],
    });
    if ((parent.rows[0] as any)?.deleted_at) {
      return { error: 'Restore the project first, then this list.', status: 409 };
    }
  }

  await db.execute({
    sql: `UPDATE ${table} SET deleted_at = NULL, deleted_by_user_id = NULL, updated_at = ? WHERE id = ?`,
    args: [isoNow(), id],
  });
  await recordActivity(db, {
    actorUserId: userId,
    action: `${kind}.restored`,
    entityType: kind,
    entityId: id,
    summary: `restored the ${kind} “${row.title}” from Recently deleted`,
    visibility: row.visibility === 'private' ? 'private' : 'family',
    ownerUserId: String(row.owner_user_id),
    metadata: { title: row.title, kind },
  });
  const fresh = await db.execute({ sql: `SELECT * FROM ${table} WHERE id = ? LIMIT 1`, args: [id] });
  return {
    item: kind === 'project' ? projectShape(fresh.rows[0]) : listShape(fresh.rows[0]),
  };
}

/** Permanently delete one item that is already in the trash. */
export async function purgeContainer(
  db: SqliteFacade,
  kind: TrashKind,
  id: number,
  userId: string,
): Promise<boolean> {
  const table = kind === 'project' ? 'projects' : 'lists';
  const existing = await db.execute({ sql: `SELECT * FROM ${table} WHERE id = ? LIMIT 1`, args: [id] });
  const row = existing.rows[0] as any;
  if (!row || !row.deleted_at) return false;
  if (row.visibility !== 'family' && row.owner_user_id !== userId) return false;
  await db.execute({ sql: `DELETE FROM ${table} WHERE id = ?`, args: [id] });
  await recordActivity(db, {
    actorUserId: userId,
    action: `${kind}.purged`,
    entityType: kind,
    entityId: id,
    summary: `permanently deleted the ${kind} “${row.title}”`,
    visibility: row.visibility === 'private' ? 'private' : 'family',
    ownerUserId: String(row.owner_user_id),
    metadata: { title: row.title, kind },
  });
  return true;
}
