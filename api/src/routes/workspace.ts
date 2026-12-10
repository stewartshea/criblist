// routes/workspace.ts
// Everything that makes up a workspace: the bootstrap snapshot the web app
// loads on sign-in, plus CRUD for projects, lists, kanban columns, tasks and
// subtasks.
//
// Privacy is enforced on every read and write with the same predicate:
//   (visibility = 'family' OR owner_user_id = <userId>)
// A family member never sees another member's private lists, projects or
// tasks, but shares everything marked `family`.
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { NAMESPACE_HOUSEHOLD_ID } from '../db-core';
import type { SqliteFacade } from '../db-core';
import { ensureRegistry } from '../namespaces';
import { isPlatformAdmin } from '../authz';
import type { AuthEnv } from '../auth';
import {
  DEFAULT_LIST_COLUMNS,
  DEFAULT_PROJECT_COLUMNS,
  OPTIONAL_TASK_FIELDS,
  columnShape,
  commentShape,
  costToCents,
  createList,
  createProject,
  createSubtask,
  createTask,
  isCompletionColumn,
  isRejectedColumn,
  isoNow,
  listShape,
  normalizeEnabledFields,
  projectShape,
  subtaskShape,
  taskShape,
} from '../workspace-core';
import {
  getTrashRetentionDays,
  listArchived,
  listTrash,
  purgeContainer,
  purgeExpired,
  restoreContainer,
  setTrashRetentionDays,
  softDeleteContainer,
} from '../trash';
import {
  listActivity,
  recordActivity,
  syncActivityVisibility,
  userDisplayName,
  type ActivityEntityType,
} from '../activity';

const workspaceRoutes = new Hono<AuthEnv>();

const VISIBILITY = z.enum(['private', 'family']);
const PRIORITY = z.enum(['low', 'normal', 'high', 'urgent']);
const VIEW = z.enum(['list', 'board']);
const ACTIVITY_ENTITY_TYPES = new Set<ActivityEntityType>([
  'project',
  'list',
  'column',
  'task',
  'subtask',
  'template',
  'member',
  'invitation',
  'household',
  'family',
  'calendar',
]);
const SORT_MODE = z.enum(['manual', 'label', 'due', 'priority', 'alpha']);
const COLUMN_ROLE = z.enum(['default', 'done', 'rejected']);
const OPTIONAL_FIELD = z.enum(OPTIONAL_TASK_FIELDS);

const columnInputSchema = z.object({
  title: z.string().min(1),
  color: z.string().nullish(),
  wipLimit: z.number().int().nullish(),
  role: COLUMN_ROLE.optional(),
  position: z.number().int().optional(),
});

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function visible(visibility: unknown, ownerUserId: unknown, userId: string): boolean {
  return visibility === 'family' || ownerUserId === userId;
}

async function familyRole(db: SqliteFacade, userId: string): Promise<string | null> {
  const res = await db.execute({
    sql: 'SELECT role FROM user_households WHERE user_id = ? AND household_id = ? LIMIT 1',
    args: [userId, NAMESPACE_HOUSEHOLD_ID],
  });
  const row = res.rows[0];
  return row ? String(row.role) : null;
}

function canManageTrash(role: string | null): boolean {
  return role === 'owner' || role === 'admin';
}

async function loadTask(db: SqliteFacade, id: number): Promise<any | null> {
  const res = await db.execute({ sql: 'SELECT * FROM tasks WHERE id = ? LIMIT 1', args: [id] });
  return res.rows[0] ?? null;
}

async function loadSubtask(db: SqliteFacade, id: number): Promise<any | null> {
  const res = await db.execute({ sql: 'SELECT * FROM subtasks WHERE id = ? LIMIT 1', args: [id] });
  return res.rows[0] ?? null;
}

async function subtasksFor(db: SqliteFacade, taskId: number): Promise<unknown[]> {
  const res = await db.execute({
    sql: 'SELECT * FROM subtasks WHERE task_id = ? ORDER BY position, id',
    args: [taskId],
  });
  return res.rows.map((r) => subtaskShape(r));
}

async function fullTask(db: SqliteFacade, id: number): Promise<any | null> {
  const row = await loadTask(db, id);
  if (!row) return null;
  return taskShape(row, await subtasksFor(db, id));
}

/** Resolve the column a task should move to when it is marked Done. */
async function doneColumnId(db: SqliteFacade, task: any): Promise<number | null> {
  const columnsFor = async (where: string, id: number) => {
    const res = await db.execute({
      sql: `SELECT id, title, role FROM board_columns WHERE ${where} = ? ORDER BY position, id`,
      args: [id],
    });
    return res.rows.map((r: any) => ({
      id: Number(r.id),
      title: String(r.title),
      role: r.role,
    }));
  };
  if (task.project_id) {
    const done = (await columnsFor('project_id', Number(task.project_id))).find(isCompletionColumn);
    if (done) return done.id;
  }
  if (task.list_id) {
    const done = (await columnsFor('list_id', Number(task.list_id))).find(isCompletionColumn);
    if (done) return done.id;
  }
  return null;
}

// ---------------------------------------------------------------------------
// GET /bootstrap — the whole visible workspace in one response
// ---------------------------------------------------------------------------
workspaceRoutes.get('/bootstrap', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const familyId = c.get('familyId');

  const userRes = await db.execute({
    sql: 'SELECT id, email, first_name, last_name FROM users WHERE id = ? LIMIT 1',
    args: [userId],
  });
  const user = (userRes.rows[0] as any) ?? null;
  const admin = await isPlatformAdmin(userId);

  const registry = await ensureRegistry();
  const famRes = await registry.execute({
    sql: 'SELECT family_id, name, family_code FROM families WHERE family_id = ? LIMIT 1',
    args: [familyId],
  });
  const fam = (famRes.rows[0] as any) ?? null;
  const role = (await familyRole(db, userId)) ?? 'member';
  const trashRetentionDays = await getTrashRetentionDays(db);
  const timezoneRes = await db.execute({
    sql: 'SELECT timezone FROM households WHERE id = ? LIMIT 1',
    args: [NAMESPACE_HOUSEHOLD_ID],
  });
  const timezone =
    typeof (timezoneRes.rows[0] as any)?.timezone === 'string'
      ? String((timezoneRes.rows[0] as any).timezone)
      : 'UTC';
  const trashCountRes = await db.execute({
    sql: `SELECT
            (SELECT COUNT(*) FROM projects WHERE deleted_at IS NOT NULL AND (visibility = 'family' OR owner_user_id = ?)) +
            (SELECT COUNT(*) FROM lists WHERE deleted_at IS NOT NULL AND (visibility = 'family' OR owner_user_id = ?)) AS cnt`,
    args: [userId, userId],
  });
  const trashCount = Number((trashCountRes.rows[0] as any)?.cnt ?? 0);
  // Custom templates the caller may see: family-shared OR their own private
  // ones. Built-in gallery templates are code-defined and never counted here.
  const templateCountRes = await db.execute({
    sql: "SELECT COUNT(*) AS cnt FROM templates WHERE (visibility = 'family' OR owner_user_id = ?)",
    args: [userId],
  });
  const templateCount = Number((templateCountRes.rows[0] as any)?.cnt ?? 0);

  const memberRes = await db.execute({
    sql: `SELECT fm.id, fm.name, fm.member_type, fm.email, fm.avatar, fm.color, fm.user_id, uh.role AS account_role
          FROM family_members fm
          LEFT JOIN user_households uh ON uh.user_id = fm.user_id AND uh.household_id = fm.household_id
          WHERE fm.household_id = ?
          ORDER BY fm.id`,
    args: [NAMESPACE_HOUSEHOLD_ID],
  });
  const members = memberRes.rows.map((r: any) => ({
    id: Number(r.id),
    name: r.name,
    memberType: r.member_type,
    email: r.email ?? null,
    avatar: r.avatar ?? null,
    color: r.color ?? null,
    userId: r.user_id ?? null,
    role: r.account_role ?? (r.user_id ? 'member' : null),
    hasAccount: Boolean(r.user_id),
  }));

  // Privacy: family-visible OR owned by me. Trash is excluded: the active
  // workspace never shows a deleted project/list, or anything nested in one.
  const projectRes = await db.execute({
    sql: `SELECT * FROM projects
          WHERE deleted_at IS NULL AND archived_at IS NULL
            AND (visibility = 'family' OR owner_user_id = ?)
          ORDER BY position, id`,
    args: [userId],
  });
  const listRes = await db.execute({
    sql: `SELECT * FROM lists
          WHERE deleted_at IS NULL AND archived_at IS NULL
            AND (project_id IS NULL OR project_id IN (
                  SELECT id FROM projects WHERE deleted_at IS NULL AND archived_at IS NULL
                ))
            AND (visibility = 'family' OR owner_user_id = ?)
          ORDER BY position, id`,
    args: [userId],
  });
  const taskRes = await db.execute({
    sql: `SELECT * FROM tasks
          WHERE (list_id IS NULL OR list_id IN (
                  SELECT id FROM lists
                  WHERE deleted_at IS NULL AND archived_at IS NULL
                    AND (project_id IS NULL OR project_id IN (
                      SELECT id FROM projects WHERE deleted_at IS NULL AND archived_at IS NULL
                    ))
                ))
            AND (project_id IS NULL OR project_id IN (
                  SELECT id FROM projects WHERE deleted_at IS NULL AND archived_at IS NULL
                ))
            AND (visibility = 'family' OR owner_user_id = ?)
          ORDER BY position, id`,
    args: [userId],
  });

  // Columns are visible when their parent list/project is visible.
  const visibleListIds = new Set(listRes.rows.map((r: any) => Number(r.id)));
  const visibleProjectIds = new Set(projectRes.rows.map((r: any) => Number(r.id)));
  const allColumns = await db.execute({ sql: 'SELECT * FROM board_columns ORDER BY position, id', args: [] });
  const columns = allColumns.rows
    .filter((r: any) => {
      const listId = r.list_id === null || r.list_id === undefined ? null : Number(r.list_id);
      const projectId = r.project_id === null || r.project_id === undefined ? null : Number(r.project_id);
      if (listId !== null) return visibleListIds.has(listId);
      if (projectId !== null) return visibleProjectIds.has(projectId);
      return false;
    })
    .map((r: any) => columnShape(r));

  const columnsByList = new Map<number, any[]>();
  const columnsByProject = new Map<number, any[]>();
  for (const column of columns) {
    if (column.listId !== null) {
      const arr = columnsByList.get(column.listId) ?? [];
      arr.push(column);
      columnsByList.set(column.listId, arr);
    }
    if (column.projectId !== null) {
      const arr = columnsByProject.get(column.projectId) ?? [];
      arr.push(column);
      columnsByProject.set(column.projectId, arr);
    }
  }

  // Subtasks grouped per task, attached only to visible tasks.
  const visibleTaskIds = new Set(taskRes.rows.map((r: any) => Number(r.id)));
  const allSubtasks = await db.execute({ sql: 'SELECT * FROM subtasks ORDER BY position, id', args: [] });
  const subtasksByTask = new Map<number, any[]>();
  for (const row of allSubtasks.rows) {
    const taskId = Number((row as any).task_id);
    if (!visibleTaskIds.has(taskId)) continue;
    const arr = subtasksByTask.get(taskId) ?? [];
    arr.push(subtaskShape(row));
    subtasksByTask.set(taskId, arr);
  }

  // Comments grouped per task, attached only to visible tasks. A comment has no
  // visibility of its own, so filtering by the visible task set is the whole
  // privacy boundary — a private task's comments never leak.
  const allComments = await db.execute({ sql: 'SELECT * FROM task_comments ORDER BY created_at, id', args: [] });
  const commentsByTask = new Map<number, any[]>();
  for (const row of allComments.rows) {
    const taskId = Number((row as any).task_id);
    if (!visibleTaskIds.has(taskId)) continue;
    const arr = commentsByTask.get(taskId) ?? [];
    arr.push(commentShape(row));
    commentsByTask.set(taskId, arr);
  }

  const tasks = taskRes.rows.map((r: any) => {
    const comments = commentsByTask.get(Number(r.id)) ?? [];
    return {
      ...taskShape(r, subtasksByTask.get(Number(r.id)) ?? []),
      commentCount: comments.length,
      latestComment: comments.length > 0 ? comments[comments.length - 1] : null,
    };
  });

  const projects = projectRes.rows.map((r: any) => ({
    ...projectShape(r),
    columns: columnsByProject.get(Number(r.id)) ?? [],
  }));
  const lists = listRes.rows.map((r: any) => ({
    ...listShape(r),
    columns: columnsByList.get(Number(r.id)) ?? [],
  }));

  // Smart-list counts, derived from the visible task set.
  const today = isoNow().slice(0, 10);
  const openTasks = tasks.filter((t) => !t.completed);
  const counts = {
    inbox: openTasks.filter((t) => t.listId === null && t.projectId === null && t.ownerUserId === userId).length,
    myDay: openTasks.filter((t) => t.myDayDate === today).length,
    starred: openTasks.filter((t) => t.starred).length,
    assignedToMe: openTasks.filter((t) => t.assignedToUserId === userId).length,
    upcoming: openTasks.filter((t) => t.dueDate !== null && t.dueDate >= today).length,
    completed: tasks.filter((t) => t.completed).length,
  };

  return c.json({
    user: user
      ? { id: user.id, email: user.email, firstName: user.first_name, lastName: user.last_name, isPlatformAdmin: admin }
      : null,
    family: fam
      ? { id: fam.family_id, name: fam.name, code: fam.family_code, role, trashRetentionDays, trashCount, templateCount, timezone }
      : { id: familyId, role, trashRetentionDays, trashCount, templateCount, timezone },
    members,
    projects,
    lists,
    columns,
    tasks,
    counts,
  });
});

// ---------------------------------------------------------------------------
// Trash — deleted projects and lists, restore, purge, and the retention window
// ---------------------------------------------------------------------------
workspaceRoutes.get('/trash', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const role = await familyRole(db, userId);
  const { items, retentionDays } = await listTrash(db, userId);
  const archivedItems = await listArchived(db, userId);
  return c.json({ items, archivedItems, retentionDays, canManage: canManageTrash(role) });
});

workspaceRoutes.patch(
  '/trash/settings',
  zValidator(
    'json',
    z.object({ retentionDays: z.number().int().min(1).max(365) }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const role = await familyRole(db, userId);
    if (!canManageTrash(role)) return c.json({ error: 'Owner or admin required' }, 403);

    const retentionDays = await setTrashRetentionDays(db, c.req.valid('json').retentionDays);
    // A shorter window applies to what is already in the trash, not just to
    // future deletes.
    await purgeExpired(db);
    await recordActivity(db, {
      actorUserId: userId,
      action: 'household.trash_retention_changed',
      entityType: 'household',
      entityId: NAMESPACE_HOUSEHOLD_ID,
      summary: `changed the Recently deleted window to ${retentionDays} ${
        retentionDays === 1 ? 'day' : 'days'
      }`,
      visibility: 'family',
      ownerUserId: userId,
      metadata: { retentionDays },
    });
    return c.json({ retentionDays });
  },
);

workspaceRoutes.post('/trash/:kind/:id{[0-9]+}/restore', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const kind = c.req.param('kind');
  if (kind !== 'project' && kind !== 'list') return c.json({ error: 'Unknown item kind' }, 400);
  const result = await restoreContainer(db, kind, Number(c.req.param('id')), userId);
  if ('error' in result) return c.json({ error: result.error }, result.status);
  return c.json({ item: result.item });
});

workspaceRoutes.delete('/trash/:kind/:id{[0-9]+}', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const kind = c.req.param('kind');
  if (kind !== 'project' && kind !== 'list') return c.json({ error: 'Unknown item kind' }, 400);
  const purged = await purgeContainer(db, kind, Number(c.req.param('id')), userId);
  if (!purged) return c.json({ error: 'Not found in the trash' }, 404);
  return c.json({ message: 'Deleted permanently' });
});

// ---------------------------------------------------------------------------
// Activity — the family's append-only audit stream, newest first
// ---------------------------------------------------------------------------
workspaceRoutes.get('/activity', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const q = c.req.query();

  const limit = q.limit ? Number(q.limit) : null;
  const before = q.before ? Number(q.before) : null;
  const entityType =
    q.entityType && ACTIVITY_ENTITY_TYPES.has(q.entityType as ActivityEntityType)
      ? (q.entityType as ActivityEntityType)
      : null;

  const page = await listActivity(db, userId, {
    limit,
    before,
    entityType,
    action: q.action ?? null,
    actorUserId: q.actor ?? null,
  });
  return c.json(page);
});

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------
workspaceRoutes.post(
  '/projects',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1),
      description: z.string().nullish(),
      icon: z.string().nullish(),
      color: z.string().nullish(),
      visibility: VISIBILITY.optional(),
      defaultView: VIEW.optional(),
      sortMode: SORT_MODE.optional(),
      enabledFields: z.array(OPTIONAL_FIELD).optional(),
      position: z.number().int().optional(),
      columns: z.array(columnInputSchema).nullish(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const body = c.req.valid('json');
    const id = await createProject(db, {
      title: body.title,
      description: body.description ?? null,
      icon: body.icon ?? null,
      color: body.color ?? null,
      visibility: body.visibility ?? 'family',
      defaultView: body.defaultView ?? 'board',
      sortMode: body.sortMode ?? 'manual',
      enabledFields: body.enabledFields,
      ownerUserId: userId,
      position: body.position ?? 0,
      columns: body.columns ?? null,
    });
    const res = await db.execute({ sql: 'SELECT * FROM projects WHERE id = ?', args: [id] });
    const cols = await db.execute({ sql: 'SELECT * FROM board_columns WHERE project_id = ? ORDER BY position, id', args: [id] });
    await recordActivity(db, {
      actorUserId: userId,
      action: 'project.created',
      entityType: 'project',
      entityId: id,
      summary: `created the project “${body.title}”`,
      visibility: body.visibility ?? 'family',
      ownerUserId: userId,
      metadata: { title: body.title },
    });
    return c.json(
      { project: { ...projectShape(res.rows[0]), columns: cols.rows.map((r) => columnShape(r)) } },
      201,
    );
  },
);

workspaceRoutes.patch(
  '/projects/:id{[0-9]+}',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1).optional(),
      description: z.string().nullish(),
      icon: z.string().nullish(),
      color: z.string().nullish(),
      visibility: VISIBILITY.optional(),
      defaultView: VIEW.optional(),
      sortMode: SORT_MODE.optional(),
      enabledFields: z.array(OPTIONAL_FIELD).optional(),
      archived: z.boolean().optional(),
      position: z.number().int().optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const id = Number(c.req.param('id'));
    const res = await db.execute({ sql: 'SELECT * FROM projects WHERE id = ? LIMIT 1', args: [id] });
    const project = res.rows[0] as any;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    if (!visible(project.visibility, project.owner_user_id, userId)) return c.json({ error: 'Project not found' }, 404);

    const body = c.req.valid('json');
    const sets: string[] = [];
    const args: unknown[] = [];
    const set = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      args.push(value);
    };
    if (body.title !== undefined) set('title', body.title);
    if (body.description !== undefined) set('description', body.description ?? null);
    if (body.icon !== undefined) set('icon', body.icon ?? null);
    if (body.color !== undefined) set('color', body.color ?? null);
    if (body.visibility !== undefined) set('visibility', body.visibility);
    if (body.defaultView !== undefined) set('default_view', body.defaultView);
    if (body.sortMode !== undefined) set('sort_mode', body.sortMode);
    if (body.enabledFields !== undefined) {
      set('enabled_fields_json', JSON.stringify(normalizeEnabledFields(body.enabledFields)));
    }
    if (body.position !== undefined) set('position', body.position);
    if (body.archived !== undefined) set('archived_at', body.archived ? isoNow() : null);
    set('updated_at', isoNow());
    args.push(id);
    await db.execute({ sql: `UPDATE projects SET ${sets.join(', ')} WHERE id = ?`, args });

    const title = body.title ?? String(project.title);
    const nextVisibility = body.visibility ?? (project.visibility as 'private' | 'family');
    if (Object.keys(body).length > 0) {
      if (body.visibility !== undefined && body.visibility !== project.visibility) {
        await syncActivityVisibility(db, 'project', id, nextVisibility, String(project.owner_user_id));
      }
      let action = 'project.updated';
      let summary = `updated the project “${title}”`;
      if (body.archived !== undefined) {
        action = body.archived ? 'project.archived' : 'project.unarchived';
        summary = body.archived
          ? `archived the project “${title}”`
          : `unarchived the project “${title}”`;
      } else if (body.visibility !== undefined && body.visibility !== project.visibility) {
        action = 'project.visibility_changed';
        summary = `made the project “${title}” ${
          nextVisibility === 'private' ? 'private' : 'shared with the family'
        }`;
      }
      await recordActivity(db, {
        actorUserId: userId,
        action,
        entityType: 'project',
        entityId: id,
        summary,
        visibility: nextVisibility,
        ownerUserId: String(project.owner_user_id),
        metadata: { title },
      });
    }

    const fresh = await db.execute({ sql: 'SELECT * FROM projects WHERE id = ?', args: [id] });
    return c.json({ project: projectShape(fresh.rows[0]) });
  },
);

workspaceRoutes.delete('/projects/:id{[0-9]+}', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const id = Number(c.req.param('id'));
  const result = await softDeleteContainer(db, 'project', id, userId);
  if (!result) return c.json({ error: 'Project not found' }, 404);
  return c.json({
    message: 'Project moved to recently deleted',
    purgeAt: result.purgeAt,
    retentionDays: result.retentionDays,
  });
});

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------
workspaceRoutes.post(
  '/lists',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1),
      projectId: z.number().int().nullish(),
      icon: z.string().nullish(),
      color: z.string().nullish(),
      visibility: VISIBILITY.optional(),
      defaultView: VIEW.optional(),
      sortMode: SORT_MODE.optional(),
      enabledFields: z.array(OPTIONAL_FIELD).optional(),
      position: z.number().int().optional(),
      columns: z.array(columnInputSchema).nullish(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const body = c.req.valid('json');

    let projectId: number | null = body.projectId ?? null;
    let inheritedVisibility: 'private' | 'family' | null = null;
    if (projectId !== null) {
      const proj = await db.execute({ sql: 'SELECT * FROM projects WHERE id = ? LIMIT 1', args: [projectId] });
      const project = proj.rows[0] as any;
      if (!project || !visible(project.visibility, project.owner_user_id, userId)) {
        return c.json({ error: 'Project not found' }, 404);
      }
      inheritedVisibility = project.visibility as 'private' | 'family';
    }

    const id = await createList(db, {
      title: body.title,
      projectId,
      icon: body.icon ?? null,
      color: body.color ?? null,
      visibility: body.visibility ?? inheritedVisibility ?? 'family',
      defaultView: body.defaultView ?? 'list',
      sortMode: body.sortMode ?? 'manual',
      enabledFields: body.enabledFields,
      ownerUserId: userId,
      position: body.position ?? 0,
      columns: body.columns ?? null,
    });
    const res = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ?', args: [id] });
    const cols = await db.execute({ sql: 'SELECT * FROM board_columns WHERE list_id = ? ORDER BY position, id', args: [id] });
    await recordActivity(db, {
      actorUserId: userId,
      action: 'list.created',
      entityType: 'list',
      entityId: id,
      summary: `created the list “${body.title}”`,
      visibility: (body.visibility ?? inheritedVisibility ?? 'family') as 'private' | 'family',
      ownerUserId: userId,
      metadata: { title: body.title, projectId },
    });
    return c.json({ list: { ...listShape(res.rows[0]), columns: cols.rows.map((r) => columnShape(r)) } }, 201);
  },
);

workspaceRoutes.patch(
  '/lists/:id{[0-9]+}',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1).optional(),
      icon: z.string().nullish(),
      color: z.string().nullish(),
      visibility: VISIBILITY.optional(),
      defaultView: VIEW.optional(),
      sortMode: SORT_MODE.optional(),
      enabledFields: z.array(OPTIONAL_FIELD).optional(),
      projectId: z.number().int().nullish(),
      archived: z.boolean().optional(),
      position: z.number().int().optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const id = Number(c.req.param('id'));
    const res = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ? LIMIT 1', args: [id] });
    const list = res.rows[0] as any;
    if (!list) return c.json({ error: 'List not found' }, 404);
    if (!visible(list.visibility, list.owner_user_id, userId)) return c.json({ error: 'List not found' }, 404);

    const body = c.req.valid('json');
    const sets: string[] = [];
    const args: unknown[] = [];
    const set = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      args.push(value);
    };
    if (body.title !== undefined) set('title', body.title);
    if (body.icon !== undefined) set('icon', body.icon ?? null);
    if (body.color !== undefined) set('color', body.color ?? null);
    if (body.visibility !== undefined) set('visibility', body.visibility);
    if (body.defaultView !== undefined) set('default_view', body.defaultView);
    if (body.sortMode !== undefined) set('sort_mode', body.sortMode);
    if (body.enabledFields !== undefined) {
      set('enabled_fields_json', JSON.stringify(normalizeEnabledFields(body.enabledFields)));
    }
    if (body.projectId !== undefined) set('project_id', body.projectId ?? null);
    if (body.position !== undefined) set('position', body.position);
    if (body.archived !== undefined) set('archived_at', body.archived ? isoNow() : null);
    set('updated_at', isoNow());
    args.push(id);
    await db.execute({ sql: `UPDATE lists SET ${sets.join(', ')} WHERE id = ?`, args });

    const title = body.title ?? String(list.title);
    const nextVisibility = body.visibility ?? (list.visibility as 'private' | 'family');
    if (Object.keys(body).length > 0) {
      if (body.visibility !== undefined && body.visibility !== list.visibility) {
        await syncActivityVisibility(db, 'list', id, nextVisibility, String(list.owner_user_id));
      }
      let action = 'list.updated';
      let summary = `updated the list “${title}”`;
      if (body.archived !== undefined) {
        action = body.archived ? 'list.archived' : 'list.unarchived';
        summary = body.archived
          ? `archived the list “${title}”`
          : `unarchived the list “${title}”`;
      } else if (body.visibility !== undefined && body.visibility !== list.visibility) {
        action = 'list.visibility_changed';
        summary = `made the list “${title}” ${
          nextVisibility === 'private' ? 'private' : 'shared with the family'
        }`;
      }
      await recordActivity(db, {
        actorUserId: userId,
        action,
        entityType: 'list',
        entityId: id,
        summary,
        visibility: nextVisibility,
        ownerUserId: String(list.owner_user_id),
        metadata: { title },
      });
    }

    const fresh = await db.execute({ sql: 'SELECT * FROM lists WHERE id = ?', args: [id] });
    return c.json({ list: listShape(fresh.rows[0]) });
  },
);

workspaceRoutes.delete('/lists/:id{[0-9]+}', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const id = Number(c.req.param('id'));
  const result = await softDeleteContainer(db, 'list', id, userId);
  if (!result) return c.json({ error: 'List not found' }, 404);
  return c.json({
    message: 'List moved to recently deleted',
    purgeAt: result.purgeAt,
    retentionDays: result.retentionDays,
  });
});

// ---------------------------------------------------------------------------
// Board columns
// ---------------------------------------------------------------------------
async function parentVisible(
  db: SqliteFacade,
  userId: string,
  listId: number | null,
  projectId: number | null,
): Promise<boolean> {
  if (listId !== null) {
    const res = await db.execute({ sql: 'SELECT visibility, owner_user_id FROM lists WHERE id = ? LIMIT 1', args: [listId] });
    const row = res.rows[0] as any;
    return Boolean(row) && visible(row.visibility, row.owner_user_id, userId);
  }
  if (projectId !== null) {
    const res = await db.execute({ sql: 'SELECT visibility, owner_user_id FROM projects WHERE id = ? LIMIT 1', args: [projectId] });
    const row = res.rows[0] as any;
    return Boolean(row) && visible(row.visibility, row.owner_user_id, userId);
  }
  return false;
}

workspaceRoutes.post(
  '/columns',
  zValidator(
    'json',
    z.object({
      listId: z.number().int().nullish(),
      projectId: z.number().int().nullish(),
      title: z.string().min(1),
      color: z.string().nullish(),
      wipLimit: z.number().int().nullish(),
      role: COLUMN_ROLE.optional(),
      position: z.number().int().optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const body = c.req.valid('json');
    const listId = body.listId ?? null;
    const projectId = body.projectId ?? null;
    if (listId === null && projectId === null) return c.json({ error: 'A column needs a listId or projectId' }, 400);
    if (!(await parentVisible(db, userId, listId, projectId))) return c.json({ error: 'Parent not found' }, 404);

    const res = await db.execute({
      sql: `INSERT INTO board_columns (list_id, project_id, title, color, wip_limit, role, position, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        listId,
        projectId,
        body.title,
        body.color ?? null,
        body.wipLimit ?? null,
        body.role ?? 'default',
        body.position ?? 0,
        isoNow(),
      ],
    });
    const fresh = await db.execute({ sql: 'SELECT * FROM board_columns WHERE id = ?', args: [res.lastInsertRowid] });
    return c.json({ column: columnShape(fresh.rows[0]) }, 201);
  },
);

workspaceRoutes.patch(
  '/columns/:id{[0-9]+}',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1).optional(),
      color: z.string().nullish(),
      wipLimit: z.number().int().nullish(),
      role: COLUMN_ROLE.optional(),
      position: z.number().int().optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const id = Number(c.req.param('id'));
    const res = await db.execute({ sql: 'SELECT * FROM board_columns WHERE id = ? LIMIT 1', args: [id] });
    const column = res.rows[0] as any;
    if (!column) return c.json({ error: 'Column not found' }, 404);
    const listId = column.list_id === null || column.list_id === undefined ? null : Number(column.list_id);
    const projectId = column.project_id === null || column.project_id === undefined ? null : Number(column.project_id);
    if (!(await parentVisible(db, userId, listId, projectId))) return c.json({ error: 'Column not found' }, 404);

    const body = c.req.valid('json');
    const sets: string[] = [];
    const args: unknown[] = [];
    const set = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      args.push(value);
    };
    if (body.title !== undefined) set('title', body.title);
    if (body.color !== undefined) set('color', body.color ?? null);
    if (body.wipLimit !== undefined) set('wip_limit', body.wipLimit ?? null);
    if (body.role !== undefined) set('role', body.role);
    if (body.position !== undefined) set('position', body.position);
    args.push(id);
    if (sets.length > 0) {
      await db.execute({ sql: `UPDATE board_columns SET ${sets.join(', ')} WHERE id = ?`, args });
    }
    const fresh = await db.execute({ sql: 'SELECT * FROM board_columns WHERE id = ?', args: [id] });
    return c.json({ column: columnShape(fresh.rows[0]) });
  },
);

workspaceRoutes.delete('/columns/:id{[0-9]+}', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const id = Number(c.req.param('id'));
  const res = await db.execute({ sql: 'SELECT * FROM board_columns WHERE id = ? LIMIT 1', args: [id] });
  const column = res.rows[0] as any;
  if (!column) return c.json({ error: 'Column not found' }, 404);
  const listId = column.list_id === null || column.list_id === undefined ? null : Number(column.list_id);
  const projectId = column.project_id === null || column.project_id === undefined ? null : Number(column.project_id);
  if (!(await parentVisible(db, userId, listId, projectId))) return c.json({ error: 'Column not found' }, 404);
  await db.execute({ sql: 'DELETE FROM board_columns WHERE id = ?', args: [id] });
  return c.json({ message: 'Column deleted' });
});

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------
async function resolveTaskParent(
  db: SqliteFacade,
  userId: string,
  listId: number | null,
  projectId: number | null,
): Promise<{ ok: true; visibility: 'private' | 'family'; projectId: number | null } | { ok: false }> {
  let inherited: 'private' | 'family' = 'private'; // Inbox defaults to private
  let resolvedProject = projectId;

  if (listId !== null) {
    const res = await db.execute({ sql: 'SELECT visibility, owner_user_id, project_id FROM lists WHERE id = ? LIMIT 1', args: [listId] });
    const list = res.rows[0] as any;
    if (!list || !visible(list.visibility, list.owner_user_id, userId)) return { ok: false };
    inherited = list.visibility as 'private' | 'family';
    if (resolvedProject === null && list.project_id !== null && list.project_id !== undefined) {
      resolvedProject = Number(list.project_id);
    }
  }
  if (resolvedProject !== null) {
    const res = await db.execute({ sql: 'SELECT visibility, owner_user_id FROM projects WHERE id = ? LIMIT 1', args: [resolvedProject] });
    const project = res.rows[0] as any;
    if (!project || !visible(project.visibility, project.owner_user_id, userId)) return { ok: false };
    if (listId === null) inherited = project.visibility as 'private' | 'family';
  }
  return { ok: true, visibility: inherited, projectId: resolvedProject };
}

workspaceRoutes.post(
  '/tasks',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1),
      listId: z.number().int().nullish(),
      projectId: z.number().int().nullish(),
      columnId: z.number().int().nullish(),
      notes: z.string().nullish(),
      visibility: VISIBILITY.optional(),
      assignedToUserId: z.string().nullish(),
      priority: PRIORITY.optional(),
      starred: z.boolean().optional(),
      myDayDate: z.string().nullish(),
      dueDate: z.string().nullish(),
      recurrenceRule: z.string().nullish(),
      labels: z.array(z.string()).optional(),
      cost: z.number().min(0).max(1_000_000).nullish(),
      position: z.number().int().optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const body = c.req.valid('json');
    const listId = body.listId ?? null;
    const projectId = body.projectId ?? null;

    const parent = await resolveTaskParent(db, userId, listId, projectId);
    if (!parent.ok) return c.json({ error: 'List or project not found' }, 404);

    const id = await createTask(db, {
      title: body.title,
      listId,
      projectId: parent.projectId,
      columnId: body.columnId ?? null,
      notes: body.notes ?? null,
      visibility: body.visibility ?? parent.visibility,
      ownerUserId: userId,
      assignedToUserId: body.assignedToUserId ?? null,
      priority: body.priority ?? 'normal',
      starred: body.starred ?? false,
      myDayDate: body.myDayDate ?? null,
      dueDate: body.dueDate ?? null,
      recurrenceRule: body.recurrenceRule ?? null,
      labels: body.labels ?? [],
      cost: body.cost ?? null,
      position: body.position ?? 0,
    });
    await recordActivity(db, {
      actorUserId: userId,
      action: 'task.created',
      entityType: 'task',
      entityId: id,
      summary: `created the task “${body.title}”`,
      visibility: body.visibility ?? parent.visibility,
      ownerUserId: userId,
      metadata: { title: body.title, listId, projectId: parent.projectId },
    });
    return c.json({ task: await fullTask(db, id) }, 201);
  },
);

workspaceRoutes.patch(
  '/tasks/:id{[0-9]+}',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1).optional(),
      notes: z.string().nullish(),
      visibility: VISIBILITY.optional(),
      assignedToUserId: z.string().nullish(),
      priority: PRIORITY.optional(),
      starred: z.boolean().optional(),
      myDayDate: z.string().nullish(),
      dueDate: z.string().nullish(),
      recurrenceRule: z.string().nullish(),
      labels: z.array(z.string()).optional(),
      cost: z.number().min(0).max(1_000_000).nullish(),
      completed: z.boolean().optional(),
      position: z.number().int().optional(),
      listId: z.number().int().nullish(),
      projectId: z.number().int().nullish(),
      columnId: z.number().int().nullish(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const id = Number(c.req.param('id'));
    const task = await loadTask(db, id);
    if (!task) return c.json({ error: 'Task not found' }, 404);
    if (!visible(task.visibility, task.owner_user_id, userId)) return c.json({ error: 'Task not found' }, 404);

    const body = c.req.valid('json');
    const sets: string[] = [];
    const args: unknown[] = [];
    const set = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      args.push(value);
    };

    if (body.title !== undefined) set('title', body.title);
    if (body.notes !== undefined) set('notes', body.notes ?? null);
    if (body.visibility !== undefined) set('visibility', body.visibility);
    if (body.assignedToUserId !== undefined) set('assigned_to_user_id', body.assignedToUserId ?? null);
    if (body.priority !== undefined) set('priority', body.priority);
    if (body.starred !== undefined) set('starred', body.starred ? 1 : 0);
    if (body.myDayDate !== undefined) set('my_day_date', body.myDayDate ?? null);
    if (body.dueDate !== undefined) set('due_date', body.dueDate ?? null);
    if (body.recurrenceRule !== undefined) set('recurrence_rule', body.recurrenceRule ?? null);
    if (body.labels !== undefined) set('labels_json', JSON.stringify(body.labels));
    if (body.cost !== undefined) set('cost_cents', costToCents(body.cost ?? null));
    if (body.position !== undefined) set('position', body.position);

    if (body.listId !== undefined) {
      const listId = body.listId ?? null;
      if (listId !== null) {
        const res = await db.execute({ sql: 'SELECT visibility, owner_user_id FROM lists WHERE id = ? LIMIT 1', args: [listId] });
        const list = res.rows[0] as any;
        if (!list || !visible(list.visibility, list.owner_user_id, userId)) return c.json({ error: 'List not found' }, 404);
      }
      set('list_id', listId);
    }
    if (body.projectId !== undefined) {
      const projectId = body.projectId ?? null;
      if (projectId !== null) {
        const res = await db.execute({ sql: 'SELECT visibility, owner_user_id FROM projects WHERE id = ? LIMIT 1', args: [projectId] });
        const project = res.rows[0] as any;
        if (!project || !visible(project.visibility, project.owner_user_id, userId)) return c.json({ error: 'Project not found' }, 404);
      }
      set('project_id', projectId);
    }

    // Column moves sync with the Done column, honoring semantic roles: a
    // `done` lane (or Done/Completed/Purchased) completes the card, while a
    // `rejected` lane (or Rejected/Declined) never marks it complete.
    let completedChange: boolean | undefined = body.completed;
    if (body.columnId !== undefined) {
      const columnId = body.columnId ?? null;
      if (columnId !== null) {
        const res = await db.execute({ sql: 'SELECT title, role FROM board_columns WHERE id = ? LIMIT 1', args: [columnId] });
        const column = res.rows[0] as any;
        if (!column) return c.json({ error: 'Column not found' }, 404);
        const target = { title: String(column.title), role: column.role };
        if (isCompletionColumn(target)) {
          completedChange = true;
        } else if (isRejectedColumn(target)) {
          // Rejected is never complete, whatever the caller asked for.
          completedChange = false;
        } else if (completedChange === undefined && Number(task.completed) === 1 && completedChange !== false) {
          // Moving out of a completion lane clears completion unless overridden.
          const prev = task.column_id === null || task.column_id === undefined ? null : Number(task.column_id);
          if (prev !== null) {
            const prevRes = await db.execute({ sql: 'SELECT title, role FROM board_columns WHERE id = ? LIMIT 1', args: [prev] });
            const prevCol = prevRes.rows[0] as any;
            if (prevCol && isCompletionColumn({ title: String(prevCol.title), role: prevCol.role })) {
              completedChange = false;
            }
          }
        }
      }
      set('column_id', columnId);
    }

    if (completedChange !== undefined) {
      if (completedChange) {
        set('completed', 1);
        set('completed_at', isoNow());
        set('completed_by_user_id', userId);
      } else {
        set('completed', 0);
        set('completed_at', null);
        set('completed_by_user_id', null);
      }
    }

    set('updated_at', isoNow());
    args.push(id);
    await db.execute({ sql: `UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`, args });

    // When marked complete (and no explicit column given), move the card to the
    // Done column of its board if one exists.
    if (completedChange === true && body.columnId === undefined) {
      const fresh = await loadTask(db, id);
      const doneId = fresh ? await doneColumnId(db, fresh) : null;
      if (doneId !== null) {
        await db.execute({ sql: 'UPDATE tasks SET column_id = ?, updated_at = ? WHERE id = ?', args: [doneId, isoNow(), id] });
      }
    }

    const title = body.title ?? String(task.title);
    const nextVisibility = body.visibility ?? (task.visibility as 'private' | 'family');
    if (Object.keys(body).length > 0) {
      if (body.visibility !== undefined && body.visibility !== task.visibility) {
        await syncActivityVisibility(db, 'task', id, nextVisibility, String(task.owner_user_id));
      }
      let action = 'task.updated';
      let summary = `updated the task “${title}”`;
      if (completedChange === true) {
        action = 'task.completed';
        summary = `completed the task “${title}”`;
      } else if (completedChange === false) {
        action = 'task.reopened';
        summary = `reopened the task “${title}”`;
      } else if (
        body.listId !== undefined ||
        body.projectId !== undefined ||
        body.columnId !== undefined
      ) {
        action = 'task.moved';
        summary = `moved the task “${title}”`;
      } else if (body.assignedToUserId !== undefined) {
        if (body.assignedToUserId) {
          const assignee = await userDisplayName(db, body.assignedToUserId);
          action = 'task.assigned';
          summary = `assigned the task “${title}” to ${assignee}`;
        } else {
          action = 'task.unassigned';
          summary = `unassigned the task “${title}”`;
        }
      } else if (body.visibility !== undefined && body.visibility !== task.visibility) {
        action = 'task.visibility_changed';
        summary = `made the task “${title}” ${
          nextVisibility === 'private' ? 'private' : 'shared with the family'
        }`;
      }
      await recordActivity(db, {
        actorUserId: userId,
        action,
        entityType: 'task',
        entityId: id,
        summary,
        visibility: nextVisibility,
        ownerUserId: String(task.owner_user_id),
        metadata: { title },
      });
    }

    return c.json({ task: await fullTask(db, id) });
  },
);

workspaceRoutes.delete('/tasks/:id{[0-9]+}', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const id = Number(c.req.param('id'));
  const task = await loadTask(db, id);
  if (!task) return c.json({ error: 'Task not found' }, 404);
  if (!visible(task.visibility, task.owner_user_id, userId)) return c.json({ error: 'Task not found' }, 404);
  await db.execute({ sql: 'DELETE FROM tasks WHERE id = ?', args: [id] });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'task.deleted',
    entityType: 'task',
    entityId: id,
    summary: `deleted the task “${task.title}”`,
    visibility: task.visibility === 'private' ? 'private' : 'family',
    ownerUserId: String(task.owner_user_id),
    metadata: { title: task.title },
  });
  return c.json({ message: 'Task deleted' });
});

// ---------------------------------------------------------------------------
// Subtasks
// ---------------------------------------------------------------------------
workspaceRoutes.post(
  '/tasks/:id{[0-9]+}/subtasks',
  zValidator('json', z.object({ title: z.string().min(1), position: z.number().int().optional() })),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const taskId = Number(c.req.param('id'));
    const task = await loadTask(db, taskId);
    if (!task) return c.json({ error: 'Task not found' }, 404);
    if (!visible(task.visibility, task.owner_user_id, userId)) return c.json({ error: 'Task not found' }, 404);

    const body = c.req.valid('json');
    const id = await createSubtask(db, taskId, body.title, body.position ?? 0);
    const fresh = await db.execute({ sql: 'SELECT * FROM subtasks WHERE id = ?', args: [id] });
    await recordActivity(db, {
      actorUserId: userId,
      action: 'subtask.created',
      entityType: 'subtask',
      entityId: id,
      summary: `added the step “${body.title}” to “${task.title}”`,
      visibility: task.visibility === 'private' ? 'private' : 'family',
      ownerUserId: String(task.owner_user_id),
      metadata: { title: body.title, taskId, taskTitle: task.title },
    });
    return c.json({ subtask: subtaskShape(fresh.rows[0]), task: await fullTask(db, taskId) }, 201);
  },
);

workspaceRoutes.patch(
  '/subtasks/:subtaskId{[0-9]+}',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1).optional(),
      completed: z.boolean().optional(),
      position: z.number().int().optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const subtaskId = Number(c.req.param('subtaskId'));
    const subtask = await loadSubtask(db, subtaskId);
    if (!subtask) return c.json({ error: 'Subtask not found' }, 404);
    const task = await loadTask(db, Number(subtask.task_id));
    if (!task || !visible(task.visibility, task.owner_user_id, userId)) return c.json({ error: 'Subtask not found' }, 404);

    const body = c.req.valid('json');
    const sets: string[] = [];
    const args: unknown[] = [];
    if (body.title !== undefined) {
      sets.push('title = ?');
      args.push(body.title);
    }
    if (body.completed !== undefined) {
      sets.push('completed = ?');
      args.push(body.completed ? 1 : 0);
    }
    if (body.position !== undefined) {
      sets.push('position = ?');
      args.push(body.position);
    }
    if (sets.length > 0) {
      args.push(subtaskId);
      await db.execute({ sql: `UPDATE subtasks SET ${sets.join(', ')} WHERE id = ?`, args });
    }
    if (sets.length > 0) {
      const title = body.title ?? String(subtask.title);
      let action = 'subtask.updated';
      let summary = `updated the step “${title}” on “${task.title}”`;
      if (body.completed !== undefined && (Number(subtask.completed) === 1) !== body.completed) {
        action = body.completed ? 'subtask.completed' : 'subtask.reopened';
        summary = body.completed
          ? `completed the step “${title}” on “${task.title}”`
          : `reopened the step “${title}” on “${task.title}”`;
      }
      await recordActivity(db, {
        actorUserId: userId,
        action,
        entityType: 'subtask',
        entityId: subtaskId,
        summary,
        visibility: task.visibility === 'private' ? 'private' : 'family',
        ownerUserId: String(task.owner_user_id),
        metadata: { title, taskId: Number(subtask.task_id), taskTitle: task.title },
      });
    }
    const fresh = await db.execute({ sql: 'SELECT * FROM subtasks WHERE id = ?', args: [subtaskId] });
    return c.json({ subtask: subtaskShape(fresh.rows[0]), task: await fullTask(db, Number(subtask.task_id)) });
  },
);

workspaceRoutes.delete('/subtasks/:subtaskId{[0-9]+}', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const subtaskId = Number(c.req.param('subtaskId'));
  const subtask = await loadSubtask(db, subtaskId);
  if (!subtask) return c.json({ error: 'Subtask not found' }, 404);
  const task = await loadTask(db, Number(subtask.task_id));
  if (!task || !visible(task.visibility, task.owner_user_id, userId)) return c.json({ error: 'Subtask not found' }, 404);
  await db.execute({ sql: 'DELETE FROM subtasks WHERE id = ?', args: [subtaskId] });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'subtask.deleted',
    entityType: 'subtask',
    entityId: subtaskId,
    summary: `deleted the step “${subtask.title}” from “${task.title}”`,
    visibility: task.visibility === 'private' ? 'private' : 'family',
    ownerUserId: String(task.owner_user_id),
    metadata: { title: subtask.title, taskId: Number(subtask.task_id), taskTitle: task.title },
  });
  return c.json({ message: 'Subtask deleted' });
});

// ---------------------------------------------------------------------------
// Task comments — the append-only decision-feedback thread
// ---------------------------------------------------------------------------
/**
 * A comment belongs to a task and inherits the task's visibility: every route
 * loads the task first and applies the same `(family OR mine)` predicate, so a
 * private task's feedback is never readable by (or writable from) anyone else.
 */
async function loadVisibleTask(db: SqliteFacade, taskId: number, userId: string): Promise<any | null> {
  const task = await loadTask(db, taskId);
  if (!task) return null;
  if (!visible(task.visibility, task.owner_user_id, userId)) return null;
  return task;
}

workspaceRoutes.get('/tasks/:id{[0-9]+}/comments', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const taskId = Number(c.req.param('id'));
  const task = await loadVisibleTask(db, taskId, userId);
  if (!task) return c.json({ error: 'Task not found' }, 404);
  const res = await db.execute({
    sql: 'SELECT * FROM task_comments WHERE task_id = ? ORDER BY created_at, id',
    args: [taskId],
  });
  return c.json({ comments: res.rows.map((r) => commentShape(r)) });
});

workspaceRoutes.post(
  '/tasks/:id{[0-9]+}/comments',
  zValidator(
    'json',
    z.object({
      body: z.string().min(1).max(4000),
      transition: z.string().max(200).nullish(),
      authorKind: z.enum(['user', 'agent']).optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const taskId = Number(c.req.param('id'));
    const task = await loadVisibleTask(db, taskId, userId);
    if (!task) return c.json({ error: 'Task not found' }, 404);

    const input = c.req.valid('json');
    const authorName = await userDisplayName(db, userId);
    const res = await db.execute({
      sql: `INSERT INTO task_comments (task_id, author_user_id, author_name, author_kind, body, transition, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [
        taskId,
        userId,
        authorName,
        input.authorKind ?? 'user',
        input.body,
        input.transition ?? null,
        isoNow(),
      ],
    });
    await recordActivity(db, {
      actorUserId: userId,
      action: 'task.commented',
      entityType: 'task',
      entityId: taskId,
      summary: `left a note on “${task.title}”`,
      visibility: task.visibility === 'private' ? 'private' : 'family',
      ownerUserId: String(task.owner_user_id),
      metadata: { title: task.title, transition: input.transition ?? null },
    });
    const fresh = await db.execute({ sql: 'SELECT * FROM task_comments WHERE id = ?', args: [res.lastInsertRowid] });
    return c.json({ comment: commentShape(fresh.rows[0]) }, 201);
  },
);

workspaceRoutes.delete('/comments/:commentId{[0-9]+}', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const commentId = Number(c.req.param('commentId'));
  const res = await db.execute({ sql: 'SELECT * FROM task_comments WHERE id = ? LIMIT 1', args: [commentId] });
  const comment = res.rows[0] as any;
  if (!comment) return c.json({ error: 'Comment not found' }, 404);
  const task = await loadVisibleTask(db, Number(comment.task_id), userId);
  if (!task) return c.json({ error: 'Comment not found' }, 404);
  await db.execute({ sql: 'DELETE FROM task_comments WHERE id = ?', args: [commentId] });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'task.comment_deleted',
    entityType: 'task',
    entityId: Number(comment.task_id),
    summary: `removed a note on “${task.title}”`,
    visibility: task.visibility === 'private' ? 'private' : 'family',
    ownerUserId: String(task.owner_user_id),
    metadata: { title: task.title },
  });
  return c.json({ message: 'Comment deleted' });
});

export { workspaceRoutes };
export { DEFAULT_LIST_COLUMNS, DEFAULT_PROJECT_COLUMNS };
