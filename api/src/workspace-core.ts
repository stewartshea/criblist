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
 * Supported value types for user-defined custom task fields.
 * Users create custom fields in Settings (e.g. Cost [currency], Store [text],
 * Product Link [url], Wrapped [checkbox]) and attach them only to the projects
 * or lists that need them.
 */
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'currency', 'url', 'date', 'checkbox'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];
const CUSTOM_FIELD_TYPE_SET = new Set<string>(CUSTOM_FIELD_TYPES);

export type CustomFieldValue = string | number | boolean | null;
export type CustomFieldValues = Record<string, CustomFieldValue>;

export function customFieldTypeFrom(raw: unknown): CustomFieldType {
  return typeof raw === 'string' && CUSTOM_FIELD_TYPE_SET.has(raw)
    ? (raw as CustomFieldType)
    : 'text';
}

/** Derive a stable lowercase snake_case key from a custom field name. */
export function slugifyFieldKey(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return slug || 'field';
}

/** Normalize an arbitrary array into unique positive integer custom-field IDs. */
export function normalizeCustomFieldIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    const id = Number(item);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Normalize an arbitrary JSON value into a clean string-keyed custom field map. */
export function normalizeCustomFieldValues(raw: unknown): CustomFieldValues {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: CustomFieldValues = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key) continue;
    if (v === null || v === undefined) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[key] = v;
    }
  }
  return out;
}

/** Coerce and validate a single custom-field value according to its fieldType. */
export function coerceCustomFieldValue(
  fieldType: CustomFieldType,
  raw: unknown,
): { ok: true; value: CustomFieldValue } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  switch (fieldType) {
    case 'text': {
      const s = String(raw).trim();
      if (!s) return { ok: true, value: null };
      if (s.length > 500) return { ok: false, error: 'Text value must be 500 characters or fewer.' };
      return { ok: true, value: s };
    }
    case 'number':
    case 'currency': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) return { ok: false, error: `Expected a valid ${fieldType} value.` };
      if (fieldType === 'currency') {
        if (n < 0 || n > 1_000_000_000) return { ok: false, error: 'Currency value out of range.' };
        return { ok: true, value: Math.round(n * 100) / 100 };
      }
      return { ok: true, value: n };
    }
    case 'url': {
      const s = String(raw).trim();
      if (!s) return { ok: true, value: null };
      try {
        const parsed = new URL(s);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { ok: false, error: 'URL must start with http:// or https://.' };
        }
        return { ok: true, value: parsed.href };
      } catch {
        return { ok: false, error: 'Enter a valid http:// or https:// URL.' };
      }
    }
    case 'date': {
      const s = String(raw).trim();
      if (!s) return { ok: true, value: null };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        return { ok: false, error: 'Date must be YYYY-MM-DD.' };
      }
      return { ok: true, value: s };
    }
    case 'checkbox': {
      if (typeof raw === 'boolean') return { ok: true, value: raw };
      if (raw === 'true' || raw === 1) return { ok: true, value: true };
      if (raw === 'false' || raw === 0) return { ok: true, value: false };
      return { ok: false, error: 'Checkbox value must be true or false.' };
    }
  }
}

export function customFieldShape(row: any) {
  return {
    id: Number(row.id),
    key: String(row.key),
    name: String(row.name),
    fieldType: customFieldTypeFrom(row.field_type),
    visibility: (row.visibility === 'private' ? 'private' : 'family') as Visibility,
    ownerUserId: String(row.owner_user_id),
    position: Number(row.position ?? 0),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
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
    customFieldIds: normalizeCustomFieldIds(parseJson<number[]>(row.custom_field_ids_json, [])),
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
    description: row.description ?? null,
    icon: row.icon ?? null,
    color: row.color ?? null,
    visibility: row.visibility,
    ownerUserId: row.owner_user_id,
    defaultView: row.default_view,
    sortMode: (row.sort_mode ?? 'manual') as SortMode,
    customFieldIds: normalizeCustomFieldIds(parseJson<number[]>(row.custom_field_ids_json, [])),
    sourceTemplateId:
      row.source_template_id === null || row.source_template_id === undefined
        ? null
        : Number(row.source_template_id),
    archivedAt: row.archived_at ?? null,
    deletedAt: row.deleted_at ?? null,
    position: Number(row.position ?? 0),
    // Public wishlist / registry sharing. `isPublic` is the single flag the UI
    // keys off to render the unmistakable "Public" indicators.
    isPublic: row.public_share_token !== null && row.public_share_token !== undefined,
    publicShareToken: row.public_share_token ?? null,
    publicAllowClaims: Number(row.public_allow_claims ?? 1) === 1,
    publicHideClaims: Number(row.public_hide_claims ?? 0) === 1,
    publicSharedAt: row.public_shared_at ?? null,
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
    customFields: normalizeCustomFieldValues(parseJson<Record<string, unknown>>(row.custom_fields_json, {})),
    completed: Number(row.completed) === 1,
    completedAt: row.completed_at ?? null,
    completedByUserId: row.completed_by_user_id ?? null,
    // Guest claims on a publicly shared list. The claim secret hash is never
    // surfaced — only the fact, who, when, and their optional note.
    claimedAt: row.claimed_at ?? null,
    claimedByName: row.claimed_by_name ?? null,
    claimedNote: row.claimed_note ?? null,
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
  customFieldIds?: number[];
  position?: number;
  columns?: Array<ColumnInput | string> | null;
  /** The custom template this project was instantiated from, if any. */
  sourceTemplateId?: number | null;
}

export async function createProject(db: SqliteFacade, input: CreateProjectInput): Promise<number> {
  const now = isoNow();
  const customFieldIds = normalizeCustomFieldIds(input.customFieldIds ?? []);
  const res = await db.execute({
    sql: `INSERT INTO projects (title, description, icon, color, visibility, owner_user_id, default_view, sort_mode, custom_field_ids_json, source_template_id, position, created_at, updated_at)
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
      JSON.stringify(customFieldIds),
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
  description?: string | null;
  projectId?: number | null;
  icon?: string | null;
  color?: string | null;
  visibility?: Visibility;
  ownerUserId: string;
  defaultView?: ProjectView;
  sortMode?: SortMode;
  customFieldIds?: number[];
  position?: number;
  columns?: Array<ColumnInput | string> | null;
  /** The custom template this list was instantiated from, if any. */
  sourceTemplateId?: number | null;
}

export async function createList(db: SqliteFacade, input: CreateListInput): Promise<number> {
  const now = isoNow();
  const customFieldIds = normalizeCustomFieldIds(input.customFieldIds ?? []);
  const res = await db.execute({
    sql: `INSERT INTO lists (project_id, title, description, icon, color, visibility, owner_user_id, default_view, sort_mode, custom_field_ids_json, source_template_id, position, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      input.projectId ?? null,
      input.title,
      input.description ?? null,
      input.icon ?? null,
      input.color ?? null,
      input.visibility ?? 'family',
      input.ownerUserId,
      input.defaultView ?? 'list',
      input.sortMode ?? 'manual',
      JSON.stringify(customFieldIds),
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
  customFields?: CustomFieldValues;
  completed?: boolean;
  position?: number;
}

export async function createTask(db: SqliteFacade, input: CreateTaskInput): Promise<number> {
  const now = isoNow();
  const completed = input.completed ? 1 : 0;
  const customFields = normalizeCustomFieldValues(input.customFields ?? {});
  const res = await db.execute({
    sql: `INSERT INTO tasks (list_id, project_id, column_id, title, notes, visibility, owner_user_id, assigned_to_user_id, priority, starred, my_day_date, due_date, recurrence_rule, labels_json, custom_fields_json, completed, completed_at, completed_by_user_id, position, created_at, updated_at)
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
      JSON.stringify(customFields),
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
