// workspace-core.ts
// Shared, dependency-light helpers for projects, lists, columns, tasks and
// subtasks: row shaping (snake_case columns -> camelCase REST shape), default
// kanban columns, and the insert paths that create a project/list together
// with its columns. Both the REST routes and the starter-content/seed scripts
// go through here so a project created by registration looks exactly like one
// created by the API.
import type { SqliteFacade } from './db-core';

export type Visibility = 'private' | 'family';
export type ProjectView = 'list' | 'board';
export type Priority = 'low' | 'normal' | 'high' | 'urgent';
/** A persisted container ordering. `manual` is the existing `position` order. */
export type SortMode = 'manual' | 'label' | 'due' | 'priority' | 'alpha';
/**
 * Optional per-task fields a container (project or list) can opt into.
 * Keeping these off by default prevents specialized fields like `cost` from
 * cluttering everyday lists (Groceries, Chores, Inbox) while establishing one
 * clean registry as more optional fields are added in the future.
 */
export const OPTIONAL_TASK_FIELDS = ['cost'] as const;
export type OptionalTaskField = (typeof OPTIONAL_TASK_FIELDS)[number];
const OPTIONAL_TASK_FIELD_SET = new Set<string>(OPTIONAL_TASK_FIELDS);

/** Filter & dedupe an arbitrary list of field slugs into known optional fields. */
export function normalizeEnabledFields(raw: unknown): OptionalTaskField[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<OptionalTaskField>();
  const out: OptionalTaskField[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    if (!OPTIONAL_TASK_FIELD_SET.has(item)) continue;
    const field = item as OptionalTaskField;
    if (seen.has(field)) continue;
    seen.add(field);
    out.push(field);
  }
  return out;
}

/**
 * The semantic role of a Kanban column. `done` marks the lane that completes a
 * card (e.g. Purchased); `rejected` marks a lane that never completes a card
 * (e.g. Rejected). `default` falls back to the column's title.
 */
export type ColumnRole = 'default' | 'done' | 'rejected';

/** Column titles that imply a completion lane when no explicit role is set. */
export const COMPLETION_COLUMN_TITLES = ['done', 'completed', 'complete', 'purchased'] as const;
/** Column titles that imply a rejected/archived lane when no role is set. */
export const REJECTED_COLUMN_TITLES = ['rejected', 'declined'] as const;

export interface ColumnInput {
  title: string;
  color?: string | null;
  wipLimit?: number | null;
  position?: number;
  role?: ColumnRole;
}

// A project is a Trello-style board with a fuller workflow up front.
export const DEFAULT_PROJECT_COLUMNS: string[] = ['To Do', 'In Progress', 'Blocked', 'Done'];
// A standalone list is a lighter Wunderlist-style list.
export const DEFAULT_LIST_COLUMNS: string[] = ['To Do', 'Doing', 'Done'];

export function isoNow(): string {
  return new Date().toISOString();
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Row shapes (snake_case -> camelCase REST)
// ---------------------------------------------------------------------------

export function projectShape(row: any) {
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description ?? null,
    icon: row.icon ?? null,
    color: row.color ?? null,
    visibility: row.visibility,
    ownerUserId: row.owner_user_id,
    defaultView: row.default_view,
    sortMode: (row.sort_mode ?? 'manual') as SortMode,
    enabledFields: normalizeEnabledFields(parseJson<string[]>(row.enabled_fields_json, [])),
    sourceTemplateId:
      row.source_template_id === null || row.source_template_id === undefined
        ? null
        : Number(row.source_template_id),
    archivedAt: row.archived_at ?? null,
    deletedAt: row.deleted_at ?? null,
    position: Number(row.position ?? 0),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

export function listShape(row: any) {
  return {
    id: Number(row.id),
    projectId: row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
    title: row.title,
    icon: row.icon ?? null,
    color: row.color ?? null,
    visibility: row.visibility,
    ownerUserId: row.owner_user_id,
    defaultView: row.default_view,
    sortMode: (row.sort_mode ?? 'manual') as SortMode,
    enabledFields: normalizeEnabledFields(parseJson<string[]>(row.enabled_fields_json, [])),
    sourceTemplateId:
      row.source_template_id === null || row.source_template_id === undefined
        ? null
        : Number(row.source_template_id),
    archivedAt: row.archived_at ?? null,
    deletedAt: row.deleted_at ?? null,
    position: Number(row.position ?? 0),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

export function columnShape(row: any) {
  return {
    id: Number(row.id),
    listId: row.list_id === null || row.list_id === undefined ? null : Number(row.list_id),
    projectId: row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
    title: row.title,
    color: row.color ?? null,
    wipLimit: row.wip_limit === null || row.wip_limit === undefined ? null : Number(row.wip_limit),
    role: columnRoleFrom(row.role),
    position: Number(row.position ?? 0),
    createdAt: row.created_at ?? null,
  };
}

/** Normalize an arbitrary stored value into a known {@link ColumnRole}. */
export function columnRoleFrom(raw: unknown): ColumnRole {
  return raw === 'done' || raw === 'rejected' ? raw : 'default';
}

/** True when the column completes a card: role `done`, or a matching title. */
export function isCompletionColumn(column: { role?: string | null; title?: string | null }): boolean {
  const role = columnRoleFrom(column.role);
  if (role === 'done') return true;
  if (role === 'rejected') return false;
  const title = String(column.title ?? '').trim().toLowerCase();
  return (COMPLETION_COLUMN_TITLES as readonly string[]).includes(title);
}

/** True when the column is a rejected/archived lane: role `rejected`, or a title. */
export function isRejectedColumn(column: { role?: string | null; title?: string | null }): boolean {
  const role = columnRoleFrom(column.role);
  if (role === 'rejected') return true;
  if (role === 'done') return false;
  const title = String(column.title ?? '').trim().toLowerCase();
  return (REJECTED_COLUMN_TITLES as readonly string[]).includes(title);
}

/** Convert a currency amount to exact integer cents (or null when unset). */
export function costToCents(cost: number | null | undefined): number | null {
  if (cost === null || cost === undefined) return null;
  return Math.round(cost * 100);
}

/** Convert exact integer cents back to a decimal currency amount. */
export function centsToCost(cents: unknown): number | null {
  if (cents === null || cents === undefined) return null;
  return Number(cents) / 100;
}

/** The camelCase REST shape of one task feedback comment. */
export function commentShape(row: any) {
  return {
    id: Number(row.id),
    taskId: Number(row.task_id),
    authorUserId: row.author_user_id,
    authorName: row.author_name,
    authorKind: row.author_kind === 'agent' ? 'agent' : 'user',
    body: row.body,
    transition: row.transition ?? null,
    createdAt: row.created_at ?? null,
  };
}

export function subtaskShape(row: any) {
  return {
    id: Number(row.id),
    taskId: Number(row.task_id),
    title: row.title,
    completed: Number(row.completed) === 1,
    position: Number(row.position ?? 0),
    createdAt: row.created_at ?? null,
  };
}

export function taskShape(row: any, subtasks: unknown[] = []) {
  const list = subtasks as any[];
  return {
    id: Number(row.id),
    listId: row.list_id === null || row.list_id === undefined ? null : Number(row.list_id),
    projectId: row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
    columnId: row.column_id === null || row.column_id === undefined ? null : Number(row.column_id),
    title: row.title,
    notes: row.notes ?? null,
    visibility: row.visibility,
    ownerUserId: row.owner_user_id,
    assignedToUserId: row.assigned_to_user_id ?? null,
    priority: row.priority ?? 'normal',
    starred: Number(row.starred) === 1,
    myDayDate: row.my_day_date ?? null,
    dueDate: row.due_date ?? null,
    recurrenceRule: row.recurrence_rule ?? null,
    labels: parseJson<string[]>(row.labels_json, []),
    cost: centsToCost(row.cost_cents),
    completed: Number(row.completed) === 1,
    completedAt: row.completed_at ?? null,
    completedByUserId: row.completed_by_user_id ?? null,
    position: Number(row.position ?? 0),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
    subtasks: list,
    subtaskCount: list.length,
    completedSubtaskCount: list.filter((s) => s.completed).length,
  };
}

// ---------------------------------------------------------------------------
// Insert paths
// ---------------------------------------------------------------------------

/** Insert a batch of columns for a list and/or project. */
export async function insertColumns(
  db: SqliteFacade,
  owner: { listId?: number | null; projectId?: number | null },
  columns: Array<ColumnInput | string>,
): Promise<void> {
  const now = isoNow();
  let position = 0;
  for (const column of columns) {
    const input: ColumnInput = typeof column === 'string' ? { title: column } : column;
    await db.execute({
      sql: `INSERT INTO board_columns (list_id, project_id, title, color, wip_limit, role, position, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        owner.listId ?? null,
        owner.projectId ?? null,
        input.title,
        input.color ?? null,
        input.wipLimit ?? null,
        columnRoleFrom(input.role),
        input.position ?? position,
        now,
      ],
    });
    position += 1;
  }
}

export interface CreateProjectInput {
  title: string;
  description?: string | null;
  icon?: string | null;
  color?: string | null;
  visibility?: Visibility;
  ownerUserId: string;
  defaultView?: ProjectView;
  sortMode?: SortMode;
  enabledFields?: OptionalTaskField[];
  position?: number;
  columns?: Array<ColumnInput | string> | null;
  /** The custom template this project was instantiated from, if any. */
  sourceTemplateId?: number | null;
}

export async function createProject(db: SqliteFacade, input: CreateProjectInput): Promise<number> {
  const now = isoNow();
  const enabledFields = normalizeEnabledFields(input.enabledFields ?? []);
  const res = await db.execute({
    sql: `INSERT INTO projects (title, description, icon, color, visibility, owner_user_id, default_view, sort_mode, enabled_fields_json, source_template_id, position, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      input.title,
      input.description ?? null,
      input.icon ?? null,
      input.color ?? null,
      input.visibility ?? 'family',
      input.ownerUserId,
      input.defaultView ?? 'board',
      input.sortMode ?? 'manual',
      JSON.stringify(enabledFields),
      input.sourceTemplateId ?? null,
      input.position ?? 0,
      now,
      now,
    ],
  });
  const projectId = res.lastInsertRowid;
  const columns =
    input.columns && input.columns.length > 0
      ? input.columns
      : DEFAULT_PROJECT_COLUMNS.map((title) => ({ title }));
  await insertColumns(db, { projectId }, columns);
  return projectId;
}

export interface CreateListInput {
  title: string;
  projectId?: number | null;
  icon?: string | null;
  color?: string | null;
  visibility?: Visibility;
  ownerUserId: string;
  defaultView?: ProjectView;
  sortMode?: SortMode;
  enabledFields?: OptionalTaskField[];
  position?: number;
  columns?: Array<ColumnInput | string> | null;
  /** The custom template this list was instantiated from, if any. */
  sourceTemplateId?: number | null;
}

export async function createList(db: SqliteFacade, input: CreateListInput): Promise<number> {
  const now = isoNow();
  const enabledFields = normalizeEnabledFields(input.enabledFields ?? []);
  const res = await db.execute({
    sql: `INSERT INTO lists (project_id, title, icon, color, visibility, owner_user_id, default_view, sort_mode, enabled_fields_json, source_template_id, position, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      input.projectId ?? null,
      input.title,
      input.icon ?? null,
      input.color ?? null,
      input.visibility ?? 'family',
      input.ownerUserId,
      input.defaultView ?? 'list',
      input.sortMode ?? 'manual',
      JSON.stringify(enabledFields),
      input.sourceTemplateId ?? null,
      input.position ?? 0,
      now,
      now,
    ],
  });
  const listId = res.lastInsertRowid;
  const columns =
    input.columns && input.columns.length > 0
      ? input.columns
      : DEFAULT_LIST_COLUMNS.map((title) => ({ title }));
  await insertColumns(db, { listId }, columns);
  return listId;
}

export interface CreateTaskInput {
  title: string;
  listId?: number | null;
  projectId?: number | null;
  columnId?: number | null;
  notes?: string | null;
  visibility?: Visibility;
  ownerUserId: string;
  assignedToUserId?: string | null;
  priority?: Priority;
  starred?: boolean;
  myDayDate?: string | null;
  dueDate?: string | null;
  recurrenceRule?: string | null;
  labels?: string[];
  cost?: number | null;
  completed?: boolean;
  position?: number;
}

export async function createTask(db: SqliteFacade, input: CreateTaskInput): Promise<number> {
  const now = isoNow();
  const completed = input.completed ? 1 : 0;
  const res = await db.execute({
    sql: `INSERT INTO tasks (list_id, project_id, column_id, title, notes, visibility, owner_user_id, assigned_to_user_id, priority, starred, my_day_date, due_date, recurrence_rule, labels_json, cost_cents, completed, completed_at, completed_by_user_id, position, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      input.listId ?? null,
      input.projectId ?? null,
      input.columnId ?? null,
      input.title,
      input.notes ?? null,
      input.visibility ?? 'family',
      input.ownerUserId,
      input.assignedToUserId ?? null,
      input.priority ?? 'normal',
      input.starred ? 1 : 0,
      input.myDayDate ?? null,
      input.dueDate ?? null,
      input.recurrenceRule ?? null,
      JSON.stringify(input.labels ?? []),
      costToCents(input.cost),
      completed,
      completed ? now : null,
      completed ? input.ownerUserId : null,
      input.position ?? 0,
      now,
      now,
    ],
  });
  return res.lastInsertRowid;
}

export async function createSubtask(
  db: SqliteFacade,
  taskId: number,
  title: string,
  position = 0,
): Promise<number> {
  const res = await db.execute({
    sql: 'INSERT INTO subtasks (task_id, title, completed, position, created_at) VALUES (?, ?, 0, ?, ?)',
    args: [taskId, title, position, isoNow()],
  });
  return res.lastInsertRowid;
}
