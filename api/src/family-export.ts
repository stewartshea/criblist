// family-export.ts
// The per-family JSON export and restore: the sanctioned bulk escape hatch for
// moving one family's data in or out of an instance. Distinct from backup.ts,
// which snapshots the *whole* encrypted data directory; this moves a single
// family's workspace as readable JSON.
//
// Privacy is the route's, not this module's: the caller passes `includePrivate`.
// An owner/admin may export everything; any other member exports only
// `visibility = 'family' OR owner_user_id = <userId>` — the same predicate the
// rest of the API applies. Restore re-applies `visibility` / `owner_user_id`
// exactly as the payload gives them, so a moved family keeps its sharing shape.
import { z } from 'zod';
import type { SqliteFacade } from './db-core';
import { NAMESPACE_HOUSEHOLD_ID } from './db-core';
import {
  CUSTOM_FIELD_TYPES,
  columnShape,
  commentShape,
  customFieldShape,
  listShape,
  normalizeCustomFieldIds,
  normalizeCustomFieldValues,
  projectShape,
  slugifyFieldKey,
  subtaskShape,
  taskShape,
} from './workspace-core';
import { parseBlueprint, templateBlueprintSchema } from './templates';

export const FAMILY_EXPORT_FORMAT = 'criblist-family-export';
export const FAMILY_EXPORT_VERSION = 1;

// ---------------------------------------------------------------------------
// Wire shape accepted by restore (and produced by export)
// ---------------------------------------------------------------------------
const nullableString = z.string().nullish();
const visibilitySchema = z.enum(['private', 'family']);
const viewSchema = z.enum(['list', 'board']);
const prioritySchema = z.enum(['low', 'normal', 'high', 'urgent']);
const sortModeSchema = z.enum(['manual', 'label', 'due', 'priority', 'alpha']);
const customFieldTypeSchema = z.enum(CUSTOM_FIELD_TYPES);
const customFieldValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const customFieldSchema = z.object({
  id: z.number().int(),
  key: z.string().min(1).optional(),
  name: z.string().min(1),
  fieldType: customFieldTypeSchema.default('text'),
  visibility: visibilitySchema.default('family'),
  ownerUserId: nullableString,
  position: z.number().default(0),
  createdAt: nullableString,
  updatedAt: nullableString,
});

const memberSchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  memberType: nullableString,
  email: nullableString,
  avatar: nullableString,
  color: nullableString,
  userId: nullableString,
});

const projectSchema = z.object({
  id: z.number().int(),
  title: z.string().min(1),
  description: nullableString,
  icon: nullableString,
  color: nullableString,
  visibility: visibilitySchema.default('family'),
  ownerUserId: nullableString,
  defaultView: viewSchema.default('board'),
  sortMode: sortModeSchema.default('manual'),
  customFieldIds: z.array(z.number().int()).default([]),
  sourceTemplateId: z.number().int().nullish(),
  archivedAt: nullableString,
  position: z.number().default(0),
  createdAt: nullableString,
  updatedAt: nullableString,
});

const listSchema = z.object({
  id: z.number().int(),
  projectId: z.number().int().nullish(),
  title: z.string().min(1),
  description: nullableString,
  icon: nullableString,
  color: nullableString,
  visibility: visibilitySchema.default('family'),
  ownerUserId: nullableString,
  defaultView: viewSchema.default('list'),
  sortMode: sortModeSchema.default('manual'),
  customFieldIds: z.array(z.number().int()).default([]),
  sourceTemplateId: z.number().int().nullish(),
  archivedAt: nullableString,
  position: z.number().default(0),
  createdAt: nullableString,
  updatedAt: nullableString,
  // Public wishlist / registry sharing (see api/src/routes/wishlists.ts).
  publicShareToken: nullableString,
  publicAllowClaims: z.boolean().default(true),
  publicHideClaims: z.boolean().default(false),
  publicSharedAt: nullableString,
});

const COLUMN_ROLE = z.enum(['default', 'done', 'rejected']);

const columnSchema = z.object({
  id: z.number().int(),
  listId: z.number().int().nullish(),
  projectId: z.number().int().nullish(),
  title: z.string().min(1),
  color: nullableString,
  wipLimit: z.number().int().nullish(),
  role: COLUMN_ROLE.default('default'),
  position: z.number().default(0),
  createdAt: nullableString,
});

const commentSchema = z.object({
  id: z.number().int(),
  taskId: z.number().int(),
  authorUserId: nullableString,
  authorName: nullableString,
  authorKind: z.enum(['user', 'agent']).default('user'),
  body: z.string().min(1),
  transition: nullableString,
  createdAt: nullableString,
});

const subtaskSchema = z.object({
  id: z.number().int(),
  taskId: z.number().int().optional(),
  title: z.string().min(1),
  completed: z.boolean().default(false),
  position: z.number().default(0),
  createdAt: nullableString,
});

const taskSchema = z.object({
  id: z.number().int(),
  listId: z.number().int().nullish(),
  projectId: z.number().int().nullish(),
  columnId: z.number().int().nullish(),
  title: z.string().min(1),
  notes: nullableString,
  visibility: visibilitySchema.default('family'),
  ownerUserId: nullableString,
  assignedToUserId: nullableString,
  priority: prioritySchema.default('normal'),
  starred: z.boolean().default(false),
  myDayDate: nullableString,
  dueDate: nullableString,
  recurrenceRule: nullableString,
  labels: z.array(z.string()).default([]),
  customFields: z.record(customFieldValueSchema).default({}),
  completed: z.boolean().default(false),
  completedAt: nullableString,
  completedByUserId: nullableString,
  // Guest claims on a publicly shared list.
  claimedAt: nullableString,
  claimedByName: nullableString,
  claimedNote: nullableString,
  claimSecretHash: nullableString,
  position: z.number().default(0),
  createdAt: nullableString,
  updatedAt: nullableString,
  subtasks: z.array(subtaskSchema).default([]),
});

const templateSchema = z.object({
  id: z.number().int(),
  title: z.string().min(1),
  description: nullableString,
  category: nullableString,
  kind: z.enum(['list', 'project']),
  icon: nullableString,
  color: nullableString,
  visibility: visibilitySchema.default('family'),
  ownerUserId: nullableString,
  defaultView: viewSchema.default('list'),
  sortMode: sortModeSchema.default('manual'),
  sourceBuiltinId: nullableString,
  position: z.number().default(0),
  blueprint: templateBlueprintSchema.default({ columns: [], tasks: [], customFields: [] }),
  createdAt: nullableString,
  updatedAt: nullableString,
});

// Inbound external calendars. `url` is a bearer secret: an export by a caller
// who does not own the feed omits it, and a restore skips URLs it does not have.
const calendarFeedSchema = z.object({
  id: z.number().int().optional(),
  ownerUserId: nullableString,
  name: z.string().min(1),
  url: nullableString,
  color: nullableString,
  shareMode: z.enum(['private', 'busy_only', 'family']).default('busy_only'),
  enabled: z.boolean().default(true),
  createdAt: nullableString,
  updatedAt: nullableString,
});

export const familyExportSchema = z.object({
  format: z.string().optional(),
  version: z.number().int().optional(),
  scope: z.enum(['full', 'visible']).optional(),
  family: z
    .object({ id: z.string().optional(), name: nullableString, timezone: nullableString })
    .partial()
    .optional(),
  members: z.array(memberSchema).default([]),
  customFields: z.array(customFieldSchema).default([]),
  templates: z.array(templateSchema).default([]),
  projects: z.array(projectSchema).default([]),
  lists: z.array(listSchema).default([]),
  columns: z.array(columnSchema).default([]),
  tasks: z.array(taskSchema).default([]),
  comments: z.array(commentSchema).default([]),
  calendarFeeds: z.array(calendarFeedSchema).default([]),
});

export type FamilyExportInput = z.infer<typeof familyExportSchema>;

export interface FamilyExport {
  format: typeof FAMILY_EXPORT_FORMAT;
  version: number;
  scope: 'full' | 'visible';
  exportedAt: string;
  family: { id: string; name: string | null; timezone: string | null };
  counts: {
    members: number;
    customFields: number;
    templates: number;
    projects: number;
    lists: number;
    columns: number;
    tasks: number;
    subtasks: number;
    comments: number;
    calendarFeeds: number;
  };
  members: Array<Record<string, unknown>>;
  customFields: Array<Record<string, unknown>>;
  templates: Array<Record<string, unknown>>;
  projects: Array<Record<string, unknown>>;
  lists: Array<Record<string, unknown>>;
  columns: Array<Record<string, unknown>>;
  tasks: Array<Record<string, unknown>>;
  comments: Array<Record<string, unknown>>;
  calendarFeeds: Array<Record<string, unknown>>;
}

export interface ExportFamilyOptions {
  familyId: string;
  /** The exporting account; only used to scope a non-owner export. */
  userId: string;
  /** Owner/admin export everything; a member exports only what they can see. */
  includePrivate: boolean;
  familyName?: string | null;
  now?: Date;
}

/**
 * Read a family's workspace as JSON. When `includePrivate` is false the read is
 * filtered to `visibility = 'family' OR owner_user_id = ?` for that caller, so a
 * private list they do not own never leaves the building.
 */
export async function buildFamilyExport(
  db: SqliteFacade,
  options: ExportFamilyOptions,
): Promise<FamilyExport> {
  const userId = options.userId;
  const now = options.now ?? new Date();

  // The visibility predicate is parameterized: `?` is the JWT userId, never
  // interpolated. Column and subtask visibility is derived from their parent,
  // exactly as the bootstrap snapshot does it.
  const projectSql = options.includePrivate
    ? 'SELECT * FROM projects ORDER BY position, id'
    : "SELECT * FROM projects WHERE (visibility = 'family' OR owner_user_id = ?) ORDER BY position, id";
  const listSql = options.includePrivate
    ? 'SELECT * FROM lists ORDER BY position, id'
    : "SELECT * FROM lists WHERE (visibility = 'family' OR owner_user_id = ?) ORDER BY position, id";
  const taskSql = options.includePrivate
    ? 'SELECT * FROM tasks ORDER BY position, id'
    : "SELECT * FROM tasks WHERE (visibility = 'family' OR owner_user_id = ?) ORDER BY position, id";
  const templateSql = options.includePrivate
    ? 'SELECT * FROM templates ORDER BY position, id'
    : "SELECT * FROM templates WHERE (visibility = 'family' OR owner_user_id = ?) ORDER BY position, id";
  const customFieldSql = options.includePrivate
    ? 'SELECT * FROM custom_fields ORDER BY position, id'
    : "SELECT * FROM custom_fields WHERE (visibility = 'family' OR owner_user_id = ?) ORDER BY position, id";
  const args = options.includePrivate ? [] : [userId];
  const feedSql = options.includePrivate
    ? 'SELECT * FROM calendar_feeds ORDER BY id'
    : "SELECT * FROM calendar_feeds WHERE (share_mode IN ('busy_only', 'family') OR owner_user_id = ?) ORDER BY id";
  const feedArgs = options.includePrivate ? [] : [userId];

  const [projectRes, listRes, taskRes, memberRes, templateRes, customFieldRes, feedRes, householdRes] = await Promise.all([
    db.execute({ sql: projectSql, args }),
    db.execute({ sql: listSql, args }),
    db.execute({ sql: taskSql, args }),
    db.execute({
      sql: `SELECT id, name, member_type, email, avatar, color, user_id
            FROM family_members WHERE household_id = ? ORDER BY id`,
      args: [NAMESPACE_HOUSEHOLD_ID],
    }),
    db.execute({ sql: templateSql, args }),
    db.execute({ sql: customFieldSql, args }),
    db.execute({ sql: feedSql, args: feedArgs }),
    db.execute({
      sql: 'SELECT timezone FROM households WHERE id = ? LIMIT 1',
      args: [NAMESPACE_HOUSEHOLD_ID],
    }),
  ]);

  const customFields = customFieldRes.rows.map((r) => customFieldShape(r));
  const visibleCustomFieldIds = new Set(customFields.map((f) => f.id));

  const projects = projectRes.rows.map((r) => {
    const shaped = projectShape(r);
    return {
      ...shaped,
      customFieldIds: shaped.customFieldIds.filter((id) => visibleCustomFieldIds.has(id)),
    };
  });
  const lists = listRes.rows.map((r) => {
    const shaped = listShape(r);
    return {
      ...shaped,
      customFieldIds: shaped.customFieldIds.filter((id) => visibleCustomFieldIds.has(id)),
    };
  });

  const visibleListIds = new Set(lists.map((l) => l.id));
  const visibleProjectIds = new Set(projects.map((p) => p.id));
  const visibleTaskIds = new Set(taskRes.rows.map((r: any) => Number(r.id)));

  const allColumns = await db.execute({ sql: 'SELECT * FROM board_columns ORDER BY position, id' });
  const columns = allColumns.rows
    .filter((r: any) => {
      const listId = r.list_id === null || r.list_id === undefined ? null : Number(r.list_id);
      const projectId =
        r.project_id === null || r.project_id === undefined ? null : Number(r.project_id);
      if (listId !== null) return visibleListIds.has(listId);
      if (projectId !== null) return visibleProjectIds.has(projectId);
      return false;
    })
    .map((r) => columnShape(r));

  const allSubtasks = await db.execute({ sql: 'SELECT * FROM subtasks ORDER BY position, id' });
  const subtasksByTask = new Map<number, unknown[]>();
  for (const row of allSubtasks.rows) {
    const taskId = Number((row as any).task_id);
    if (!visibleTaskIds.has(taskId)) continue;
    const arr = subtasksByTask.get(taskId) ?? [];
    arr.push(subtaskShape(row));
    subtasksByTask.set(taskId, arr);
  }

  const shapedTasks = taskRes.rows.map((r: any) => {
    const shaped = taskShape(r, subtasksByTask.get(Number(r.id)) ?? []);
    const filteredValues: Record<string, string | number | boolean | null> = {};
    for (const [k, v] of Object.entries(shaped.customFields)) {
      if (visibleCustomFieldIds.has(Number(k))) filteredValues[k] = v;
    }
    return {
      ...shaped,
      customFields: filteredValues,
      claimSecretHash: r.claim_secret_hash ?? null,
    };
  });

  // Comments are scoped to the exported (visible) tasks: a comment has no
  // visibility of its own, so a non-owner export omits feedback on a task it
  // could not export in the first place.
  const allComments = await db.execute({ sql: 'SELECT * FROM task_comments ORDER BY id' });
  const comments = allComments.rows
    .map((r: any) => commentShape(r))
    .filter((c: any) => visibleTaskIds.has(Number(c.taskId)));

  const members = memberRes.rows.map((r: any) => ({
    id: Number(r.id),
    name: r.name,
    memberType: r.member_type ?? null,
    email: r.email ?? null,
    avatar: r.avatar ?? null,
    color: r.color ?? null,
    userId: r.user_id ?? null,
  }));

  const subtasks = shapedTasks.reduce(
    (n, t: any) => n + (t.subtasks as unknown[]).length,
    0,
  );

  const templates = (templateRes.rows as any[]).map((row) => ({
    id: Number(row.id),
    title: row.title,
    description: row.description ?? null,
    category: row.category ?? null,
    kind: row.kind,
    icon: row.icon ?? null,
    color: row.color ?? null,
    visibility: row.visibility,
    ownerUserId: row.owner_user_id,
    defaultView: row.default_view,
    sortMode: row.sort_mode ?? 'manual',
    sourceBuiltinId: row.source_builtin_id ?? null,
    position: Number(row.position ?? 0),
    blueprint: parseBlueprint(row.blueprint_json),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  }));

  // The feed URL is a bearer secret: include it only on feeds this caller owns.
  const calendarFeeds = (feedRes.rows as any[]).map((row) => ({
    id: Number(row.id),
    ownerUserId: row.owner_user_id,
    name: row.name,
    url: String(row.owner_user_id) === userId ? row.url : null,
    color: row.color ?? null,
    shareMode: row.share_mode,
    enabled: Number(row.enabled) === 1,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  }));

  const timezoneRaw = (householdRes.rows[0] as any)?.timezone;
  const timezone = typeof timezoneRaw === 'string' && timezoneRaw ? timezoneRaw : 'UTC';

  return {
    format: FAMILY_EXPORT_FORMAT,
    version: FAMILY_EXPORT_VERSION,
    scope: options.includePrivate ? 'full' : 'visible',
    exportedAt: now.toISOString(),
    family: { id: options.familyId, name: options.familyName ?? null, timezone },
    counts: {
      members: members.length,
      customFields: customFields.length,
      templates: templates.length,
      projects: projects.length,
      lists: lists.length,
      columns: columns.length,
      tasks: shapedTasks.length,
      subtasks,
      comments: comments.length,
      calendarFeeds: calendarFeeds.length,
    },
    members,
    customFields,
    templates,
    projects,
    lists,
    columns,
    tasks: shapedTasks,
    comments,
    calendarFeeds,
  };
}

export interface RestoreFamilyResult {
  members: number;
  customFields: number;
  templates: number;
  projects: number;
  lists: number;
  columns: number;
  tasks: number;
  subtasks: number;
  comments: number;
  calendarFeeds: number;
}

function idOrNull(value: number | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

/**
 * Replace a family's workspace with the payload, re-applying every row's
 * `visibility` and `owner_user_id` as given. Children first on the way out,
 * parents first on the way in, all inside one transaction so a bad payload
 * leaves the family untouched.
 *
 * Foreign keys are repaired rather than trusted: a list/project/column/task
 * parent id that is not present in the payload becomes NULL, so a hand-edited
 * file cannot fail the whole restore on a dangling reference.
 *
 * `fallbackOwner` fills a missing `ownerUserId` (the NOT NULL column) — normally
 * there is one, but a hand-written file might omit it.
 */
export async function restoreFamily(
  db: SqliteFacade,
  payload: FamilyExportInput,
  options: { userId: string; now?: Date },
): Promise<RestoreFamilyResult> {
  const now = (options.now ?? new Date()).toISOString();
  const fallbackOwner = options.userId;

  return db.transaction(async (tx) => {
    // ── Wipe the family's workspace content, children before parents ──────
    await tx.execute({ sql: 'DELETE FROM task_comments' });
    await tx.execute({ sql: 'DELETE FROM subtasks' });
    await tx.execute({ sql: 'DELETE FROM tasks' });
    await tx.execute({ sql: 'DELETE FROM board_columns' });
    await tx.execute({ sql: 'DELETE FROM lists' });
    await tx.execute({ sql: 'DELETE FROM projects' });
    // Templates are parented by nobody, but lists/projects reference them, so
    // they must go after those children are gone.
    await tx.execute({ sql: 'DELETE FROM templates' });
    await tx.execute({ sql: 'DELETE FROM custom_fields' });
    // Cached calendar occurrences are rebuilt by sync; tokens live in the
    // registry and are never exported. Feeds are re-inserted below.
    await tx.execute({ sql: 'DELETE FROM calendar_events' });
    await tx.execute({ sql: 'DELETE FROM calendar_feeds' });
    await tx.execute({ sql: 'DELETE FROM family_members' });

    const projectIds = new Set(payload.projects.map((p) => p.id));
    const listIds = new Set(payload.lists.map((l) => l.id));
    const columnIds = new Set(payload.columns.map((c) => c.id));
    const templateIds = new Set(payload.templates.map((t) => t.id));
    const customFieldIds = new Set(payload.customFields.map((f) => f.id));
    const taskIds = new Set(payload.tasks.map((t) => t.id));

    // ── Household timezone ────────────────────────────────────────────────
    const restoredTimezone = payload.family?.timezone;
    if (typeof restoredTimezone === 'string' && restoredTimezone) {
      await tx.execute({
        sql: 'UPDATE households SET timezone = ?, updated_at = ? WHERE id = ?',
        args: [restoredTimezone, now, NAMESPACE_HOUSEHOLD_ID],
      });
    }

    // ── Members ───────────────────────────────────────────────────────────
    for (const m of payload.members) {
      await tx.execute({
        sql: `INSERT INTO family_members (id, household_id, name, member_type, email, avatar, color, user_id, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          m.id,
          NAMESPACE_HOUSEHOLD_ID,
          m.name,
          m.memberType ?? 'adult',
          m.email ?? null,
          m.avatar ?? null,
          m.color ?? null,
          m.userId ?? null,
          now,
          now,
        ],
      });
    }

    // ── Custom fields ─────────────────────────────────────────────────────
    for (const f of payload.customFields) {
      await tx.execute({
        sql: `INSERT INTO custom_fields (id, key, name, field_type, visibility, owner_user_id, position, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          f.id,
          f.key ?? slugifyFieldKey(f.name),
          f.name,
          f.fieldType ?? 'text',
          f.visibility,
          f.ownerUserId ?? fallbackOwner,
          f.position,
          f.createdAt ?? now,
          f.updatedAt ?? now,
        ],
      });
    }

    // ── Templates ─────────────────────────────────────────────────────────
    // Inserted before projects/lists so their source_template_id references
    // resolve. Visibility/owner_user_id are re-applied exactly as given.
    for (const t of payload.templates) {
      await tx.execute({
        sql: `INSERT INTO templates (id, title, description, category, kind, icon, color, visibility, owner_user_id, default_view, sort_mode, source_builtin_id, blueprint_json, position, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          t.id,
          t.title,
          t.description ?? null,
          t.category ?? null,
          t.kind,
          t.icon ?? null,
          t.color ?? null,
          t.visibility,
          t.ownerUserId ?? fallbackOwner,
          t.defaultView,
          t.sortMode ?? 'manual',
          t.sourceBuiltinId ?? null,
          JSON.stringify(t.blueprint ?? { columns: [], tasks: [], customFields: [] }),
          t.position,
          t.createdAt ?? now,
          t.updatedAt ?? now,
        ],
      });
    }

    // ── Projects ──────────────────────────────────────────────────────────
    for (const p of payload.projects) {
      const sourceTemplateId = idOrNull(p.sourceTemplateId);
      const attached = normalizeCustomFieldIds(p.customFieldIds ?? []).filter((id) =>
        customFieldIds.has(id),
      );
      await tx.execute({
        sql: `INSERT INTO projects (id, title, description, icon, color, visibility, owner_user_id, default_view, sort_mode, custom_field_ids_json, source_template_id, archived_at, position, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          p.id,
          p.title,
          p.description ?? null,
          p.icon ?? null,
          p.color ?? null,
          p.visibility,
          p.ownerUserId ?? fallbackOwner,
          p.defaultView,
          p.sortMode ?? 'manual',
          JSON.stringify(attached),
          sourceTemplateId !== null && templateIds.has(sourceTemplateId) ? sourceTemplateId : null,
          p.archivedAt ?? null,
          p.position,
          p.createdAt ?? now,
          p.updatedAt ?? now,
        ],
      });
    }

    // ── Lists ─────────────────────────────────────────────────────────────
    for (const l of payload.lists) {
      const projectId = idOrNull(l.projectId);
      const sourceTemplateId = idOrNull(l.sourceTemplateId);
      const attached = normalizeCustomFieldIds(l.customFieldIds ?? []).filter((id) =>
        customFieldIds.has(id),
      );
      await tx.execute({
        sql: `INSERT INTO lists (id, project_id, title, description, icon, color, visibility, owner_user_id, default_view, sort_mode, custom_field_ids_json, source_template_id, archived_at, position, created_at, updated_at, public_share_token, public_allow_claims, public_hide_claims, public_shared_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          l.id,
          projectId !== null && projectIds.has(projectId) ? projectId : null,
          l.title,
          l.description ?? null,
          l.icon ?? null,
          l.color ?? null,
          l.visibility,
          l.ownerUserId ?? fallbackOwner,
          l.defaultView,
          l.sortMode ?? 'manual',
          JSON.stringify(attached),
          sourceTemplateId !== null && templateIds.has(sourceTemplateId) ? sourceTemplateId : null,
          l.archivedAt ?? null,
          l.position,
          l.createdAt ?? now,
          l.updatedAt ?? now,
          l.publicShareToken ?? null,
          l.publicAllowClaims === false ? 0 : 1,
          l.publicHideClaims ? 1 : 0,
          l.publicSharedAt ?? null,
        ],
      });
    }

    // ── Board columns ─────────────────────────────────────────────────────
    for (const col of payload.columns) {
      const listId = idOrNull(col.listId);
      const projectId = idOrNull(col.projectId);
      await tx.execute({
        sql: `INSERT INTO board_columns (id, list_id, project_id, title, color, wip_limit, role, position, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          col.id,
          listId !== null && listIds.has(listId) ? listId : null,
          projectId !== null && projectIds.has(projectId) ? projectId : null,
          col.title,
          col.color ?? null,
          col.wipLimit ?? null,
          col.role ?? 'default',
          col.position,
          col.createdAt ?? now,
        ],
      });
    }

    // ── Tasks ─────────────────────────────────────────────────────────────
    let subtaskCount = 0;
    for (const t of payload.tasks) {
      const listId = idOrNull(t.listId);
      const projectId = idOrNull(t.projectId);
      const columnId = idOrNull(t.columnId);
      const completed = t.completed ? 1 : 0;
      const cleanedFields: Record<string, string | number | boolean | null> = {};
      for (const [k, v] of Object.entries(normalizeCustomFieldValues(t.customFields ?? {}))) {
        if (customFieldIds.has(Number(k))) cleanedFields[k] = v;
      }
      await tx.execute({
        sql: `INSERT INTO tasks (id, list_id, project_id, column_id, title, notes, visibility, owner_user_id, assigned_to_user_id, priority, starred, my_day_date, due_date, recurrence_rule, labels_json, custom_fields_json, completed, completed_at, completed_by_user_id, position, created_at, updated_at, claimed_at, claimed_by_name, claimed_note, claim_secret_hash)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          t.id,
          listId !== null && listIds.has(listId) ? listId : null,
          projectId !== null && projectIds.has(projectId) ? projectId : null,
          columnId !== null && columnIds.has(columnId) ? columnId : null,
          t.title,
          t.notes ?? null,
          t.visibility,
          t.ownerUserId ?? fallbackOwner,
          t.assignedToUserId ?? null,
          t.priority,
          t.starred ? 1 : 0,
          t.myDayDate ?? null,
          t.dueDate ?? null,
          t.recurrenceRule ?? null,
          JSON.stringify(t.labels ?? []),
          JSON.stringify(cleanedFields),
          completed,
          completed ? (t.completedAt ?? now) : null,
          completed ? (t.completedByUserId ?? t.ownerUserId ?? fallbackOwner) : null,
          t.position,
          t.createdAt ?? now,
          t.updatedAt ?? now,
          t.claimedAt ?? null,
          t.claimedByName ?? null,
          t.claimedNote ?? null,
          t.claimSecretHash ?? null,
        ],
      });

      // ── Subtasks ────────────────────────────────────────────────────────
      for (const s of t.subtasks) {
        await tx.execute({
          sql: 'INSERT INTO subtasks (id, task_id, title, completed, position, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          args: [s.id, t.id, s.title, s.completed ? 1 : 0, s.position, s.createdAt ?? now],
        });
        subtaskCount += 1;
      }
    }

    // ── Task comments ─────────────────────────────────────────────────────
    // Inserted after tasks so the task_id foreign key resolves; a comment whose
    // task is not in the payload is skipped rather than failing the restore.
    let commentCount = 0;
    for (const c of payload.comments) {
      if (!taskIds.has(c.taskId)) continue;
      await tx.execute({
        sql: `INSERT INTO task_comments (id, task_id, author_user_id, author_name, author_kind, body, transition, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          c.id,
          c.taskId,
          c.authorUserId ?? fallbackOwner,
          c.authorName ?? 'Someone',
          c.authorKind ?? 'user',
          c.body,
          c.transition ?? null,
          c.createdAt ?? now,
        ],
      });
      commentCount += 1;
    }

    // ── Calendar feeds ────────────────────────────────────────────────────
    // Only feeds carrying a URL can be restored; a non-owner export stripped
    // it, and a URL-less feed would be un-syncable.
    let calendarFeedCount = 0;
    for (const feed of payload.calendarFeeds) {
      if (!feed.url) continue;
      await tx.execute({
        sql: `INSERT INTO calendar_feeds
                (id, owner_user_id, name, url, color, share_mode, enabled, consecutive_errors, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        args: [
          feed.id ?? null,
          feed.ownerUserId ?? fallbackOwner,
          feed.name,
          feed.url,
          feed.color ?? null,
          feed.shareMode,
          feed.enabled ? 1 : 0,
          feed.createdAt ?? now,
          feed.updatedAt ?? now,
        ],
      });
      calendarFeedCount += 1;
    }

    return {
      members: payload.members.length,
      customFields: payload.customFields.length,
      templates: payload.templates.length,
      projects: payload.projects.length,
      lists: payload.lists.length,
      columns: payload.columns.length,
      tasks: payload.tasks.length,
      subtasks: subtaskCount,
      comments: commentCount,
      calendarFeeds: calendarFeedCount,
    };
  });
}
