// templates.ts
// Reusable List & Project templates: the shared implementation behind the REST
// routes and the MCP tools.
//
// A template captures a workflow once — columns, tasks, subtasks, notes,
// labels, priorities, and view/sort defaults — so a household can stamp it out
// again and again (year over year) without rebuilding it by hand.
//
// Two tiers share one shape:
//   - Built-in gallery templates (`template-gallery.ts`) are code-defined,
//     read-only, and never touch the database.
//   - Custom templates live in the family's encrypted SQLite file (migration v5)
//     and carry the same inner privacy boundary as everything else:
//     `visibility` ('private' | 'family') + `owner_user_id`.
//
// Instantiation runs inside a single `db.transaction(...)` so a template either
// produces a complete, consistent container or nothing at all.
import { z } from 'zod';
import type { SqliteFacade } from './db-core';
import {
  CUSTOM_FIELD_TYPES,
  DEFAULT_LIST_COLUMNS,
  DEFAULT_PROJECT_COLUMNS,
  coerceCustomFieldValue,
  columnRoleFrom,
  columnShape,
  createList,
  createProject,
  createSubtask,
  createTask,
  customFieldShape,
  isoNow,
  listShape,
  normalizeCustomFieldIds,
  normalizeCustomFieldValues,
  projectShape,
  slugifyFieldKey,
  subtaskShape,
  taskShape,
  type ColumnInput,
  type CustomFieldValues,
  type SortMode,
  type Visibility,
} from './workspace-core';
import { recordActivity, syncActivityVisibility } from './activity';
import { BUILTIN_TEMPLATES, findBuiltinTemplate } from './template-gallery';

// ---------------------------------------------------------------------------
// Zod schemas — the canonical blueprint contract, shared by REST, MCP and the
// export/restore payload.
// ---------------------------------------------------------------------------
export const templateColumnSchema = z.object({
  title: z.string().trim().min(1).max(120),
  color: z.string().nullish(),
  wipLimit: z.number().int().positive().nullish(),
  position: z.number().int().optional(),
  /** The lane's semantic role: a completion or rejected lane, or `default`. */
  role: z.enum(['default', 'done', 'rejected']).optional(),
});

export const templateSubtaskSchema = z.object({
  title: z.string().trim().min(1).max(500),
  position: z.number().int().optional(),
});

export const templateCustomFieldSchema = z.object({
  key: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(60),
  fieldType: z.enum(CUSTOM_FIELD_TYPES).default('text'),
});

const templateFieldValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const templateTaskSchema = z.object({
  title: z.string().trim().min(1).max(500),
  notes: z.string().max(10000).nullish(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  labels: z.array(z.string().trim().min(1).max(60)).default([]),
  /** Portable custom field values keyed by field `key` (e.g. `{ cost: 65 }`). */
  customFields: z.record(templateFieldValueSchema).default({}),
  columnIndex: z.number().int().min(0).nullish(),
  dueOffsetDays: z.number().int().min(-365).max(3650).nullish(),
  subtasks: z.array(templateSubtaskSchema).default([]),
});

export const templateBlueprintSchema = z.object({
  columns: z.array(templateColumnSchema).default([]),
  tasks: z.array(templateTaskSchema).default([]),
  /** Portable custom field definitions attached to containers stamped from this template. */
  customFields: z.array(templateCustomFieldSchema).default([]),
});

export type TemplateCustomField = z.infer<typeof templateCustomFieldSchema>;
export type TemplateColumn = z.infer<typeof templateColumnSchema>;
export type TemplateSubtask = z.infer<typeof templateSubtaskSchema>;
export type TemplateTask = z.infer<typeof templateTaskSchema>;
export type TemplateBlueprint = z.infer<typeof templateBlueprintSchema>;

// ---------------------------------------------------------------------------
// Canonical record shape (camelCase). `id` is a string everywhere —
// `"builtin:<slug>"` for a gallery template, `"42"` for a custom row — so a URL
// `:id` and the client's keying are uniform across both tiers.
// ---------------------------------------------------------------------------
export interface TemplateRecord {
  id: string;
  isBuiltIn: boolean;
  title: string;
  description: string | null;
  category: string | null;
  kind: 'list' | 'project';
  icon: string | null;
  color: string | null;
  visibility: Visibility;
  ownerUserId: string | null;
  defaultView: 'list' | 'board';
  sortMode: SortMode;
  sourceBuiltinId: string | null;
  position: number;
  blueprint: TemplateBlueprint;
  taskCount: number;
  subtaskCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * A template operation that cannot be satisfied (a built-in being edited, a
 * missing/invisible template). Routes map `status` onto the HTTP response.
 */
export class TemplateError extends Error {
  constructor(
    readonly status: 400 | 403 | 404,
    message: string,
  ) {
    super(message);
    this.name = 'TemplateError';
  }
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

/** Parse a custom template's numeric id, or null for a built-in / malformed id. */
function numericId(id: string | number): number | null {
  if (typeof id === 'number') return Number.isInteger(id) && id > 0 ? id : null;
  return /^\d+$/.test(id.trim()) ? Number(id) : null;
}

function parseLabels(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') {
    try {
      const value = JSON.parse(raw);
      return Array.isArray(value) ? value.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizePriority(raw: unknown): TemplateTask['priority'] {
  return raw === 'low' || raw === 'high' || raw === 'urgent' ? raw : 'normal';
}

/** Validate and normalize an arbitrary blueprint value (string JSON or object). */
export function parseBlueprint(raw: unknown): TemplateBlueprint {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      value = {};
    }
  }
  const parsed = templateBlueprintSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { columns: [], tasks: [], customFields: [] };
}

/**
 * Pure UTC calendar math on a `YYYY-MM-DD` anchor: add `offsetDays`, with zero
 * timezone drift (never round-trips through a local `Date`).
 */
export function addDaysToIsoDate(anchorDate: string, offsetDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(anchorDate.trim());
  if (!match) {
    const fallback = new Date(anchorDate);
    if (Number.isNaN(fallback.getTime())) return anchorDate;
    fallback.setUTCDate(fallback.getUTCDate() + offsetDays);
    return fallback.toISOString().slice(0, 10);
  }
  const base = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(base + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function customTemplateShape(row: any): TemplateRecord {
  const blueprint = parseBlueprint(row.blueprint_json);
  return {
    id: String(row.id),
    isBuiltIn: false,
    title: String(row.title),
    description: row.description ?? null,
    category: row.category ?? null,
    kind: row.kind === 'project' ? 'project' : 'list',
    icon: row.icon ?? null,
    color: row.color ?? null,
    visibility: row.visibility === 'private' ? 'private' : 'family',
    ownerUserId: row.owner_user_id ?? null,
    defaultView: row.default_view === 'board' ? 'board' : 'list',
    sortMode: (row.sort_mode ?? 'manual') as SortMode,
    sourceBuiltinId: row.source_builtin_id ?? null,
    position: Number(row.position ?? 0),
    blueprint,
    taskCount: blueprint.tasks.length,
    subtaskCount: blueprint.tasks.reduce((n, t) => n + t.subtasks.length, 0),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

async function fetchSubtasks(db: SqliteFacade, taskIds: number[]) {
  if (taskIds.length === 0) return { rows: [] as Record<string, unknown>[] };
  const placeholders = taskIds.map(() => '?').join(',');
  return db.execute({
    sql: `SELECT * FROM subtasks WHERE task_id IN (${placeholders}) ORDER BY position, id`,
    args: taskIds,
  });
}

async function shapedContainer(db: SqliteFacade, kind: 'list' | 'project', id: number) {
  const table = kind === 'project' ? 'projects' : 'lists';
  const res = await db.execute({ sql: `SELECT * FROM ${table} WHERE id = ? LIMIT 1`, args: [id] });
  const columns = await db.execute({
    sql:
      kind === 'project'
        ? 'SELECT * FROM board_columns WHERE project_id = ? ORDER BY position, id'
        : 'SELECT * FROM board_columns WHERE list_id = ? ORDER BY position, id',
    args: [id],
  });
  const base = kind === 'project' ? projectShape(res.rows[0]) : listShape(res.rows[0]);
  return { ...base, columns: columns.rows.map((r) => columnShape(r)) };
}

async function tasksForContainer(db: SqliteFacade, kind: 'list' | 'project', id: number) {
  const res = await db.execute({
    sql:
      kind === 'project'
        ? 'SELECT * FROM tasks WHERE project_id = ? ORDER BY position, id'
        : 'SELECT * FROM tasks WHERE list_id = ? ORDER BY position, id',
    args: [id],
  });
  const subtasks = await fetchSubtasks(db, res.rows.map((r: any) => Number(r.id)));
  const byTask = new Map<number, unknown[]>();
  for (const row of subtasks.rows as any[]) {
    const taskId = Number(row.task_id);
    const arr = byTask.get(taskId) ?? [];
    arr.push(subtaskShape(row));
    byTask.set(taskId, arr);
  }
  return res.rows.map((r: any) => taskShape(r, byTask.get(Number(r.id)) ?? []));
}

/** The created column a blueprint task maps to (see the spec's fallbacks). */
function resolveColumnId(
  kind: 'list' | 'project',
  columns: Array<{ id: number }>,
  columnIndex: number | null,
): number | null {
  if (columns.length === 0) return null;
  if (columnIndex !== null && columnIndex >= 0 && columnIndex < columns.length) {
    return columns[columnIndex]!.id;
  }
  if (kind === 'project') return columns[0]!.id;
  const index = columnIndex ?? 0;
  return index >= 0 && index < columns.length ? columns[index]!.id : null;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ListTemplateFilters {
  category?: string | null;
  kind?: 'list' | 'project' | null;
}

/**
 * Every template the caller may see: the full built-in gallery plus the custom
 * templates filtered by `(visibility = 'family' OR owner_user_id = ?)`.
 */
export async function listTemplates(
  db: SqliteFacade,
  userId: string,
  filters: ListTemplateFilters = {},
): Promise<{ builtIn: TemplateRecord[]; custom: TemplateRecord[] }> {
  const matches = (t: TemplateRecord) =>
    (!filters.category || t.category === filters.category) &&
    (!filters.kind || t.kind === filters.kind);

  const builtIn = BUILTIN_TEMPLATES.filter(matches);

  // The visibility predicate is parameterized: `?` is the JWT userId, never
  // interpolated.
  const res = await db.execute({
    sql: "SELECT * FROM templates WHERE (visibility = 'family' OR owner_user_id = ?) ORDER BY position, id",
    args: [userId],
  });
  const custom = res.rows.map((r) => customTemplateShape(r)).filter(matches);
  return { builtIn, custom };
}

/** One built-in or visible custom template, or null when missing/invisible. */
export async function getTemplateById(
  db: SqliteFacade,
  userId: string,
  id: string,
): Promise<TemplateRecord | null> {
  const builtin = findBuiltinTemplate(id);
  if (builtin) return builtin;

  const numeric = numericId(id);
  if (numeric === null) return null;
  const res = await db.execute({ sql: 'SELECT * FROM templates WHERE id = ? LIMIT 1', args: [numeric] });
  const row = res.rows[0] as any;
  if (!row) return null;
  if (row.visibility !== 'family' && row.owner_user_id !== userId) return null;
  return customTemplateShape(row);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export interface CreateTemplateInput {
  title?: string;
  description?: string | null;
  category?: string | null;
  kind?: 'list' | 'project';
  icon?: string | null;
  color?: string | null;
  visibility?: Visibility;
  defaultView?: 'list' | 'board';
  sortMode?: SortMode;
  position?: number;
  /** Fork a built-in gallery template, seeding the fields/blueprint from it. */
  sourceBuiltinId?: string | null;
  /** Clone an existing visible custom template. */
  sourceTemplateId?: number | null;
  blueprint?: TemplateBlueprint;
}

/**
 * Create a custom template from scratch, or seeded from a built-in gallery
 * template or another visible custom template. Explicit fields always win over
 * the seed.
 */
export async function createCustomTemplate(
  db: SqliteFacade,
  userId: string,
  input: CreateTemplateInput,
): Promise<TemplateRecord> {
  let seed: Partial<CreateTemplateInput> = {};
  let sourceBuiltinId = input.sourceBuiltinId ?? null;

  if (input.sourceBuiltinId) {
    const builtin = findBuiltinTemplate(input.sourceBuiltinId);
    if (!builtin) throw new TemplateError(404, 'Built-in template not found');
    seed = {
      title: builtin.title,
      description: builtin.description,
      category: builtin.category,
      kind: builtin.kind,
      icon: builtin.icon,
      color: builtin.color,
      defaultView: builtin.defaultView,
      sortMode: builtin.sortMode,
      blueprint: builtin.blueprint,
    };
    sourceBuiltinId = builtin.id;
  } else if (input.sourceTemplateId !== null && input.sourceTemplateId !== undefined) {
    const source = await getTemplateById(db, userId, String(input.sourceTemplateId));
    if (!source) throw new TemplateError(404, 'Template not found');
    seed = {
      title: source.title,
      description: source.description,
      category: source.category,
      kind: source.kind,
      icon: source.icon,
      color: source.color,
      defaultView: source.defaultView,
      sortMode: source.sortMode,
      blueprint: source.blueprint,
    };
    sourceBuiltinId = source.sourceBuiltinId;
  }

  const title = (input.title ?? seed.title ?? 'Untitled template').trim() || 'Untitled template';
  const kind = input.kind ?? seed.kind ?? 'list';
  const description = input.description !== undefined ? input.description : seed.description ?? null;
  const category = input.category !== undefined ? input.category : seed.category ?? null;
  const icon = input.icon !== undefined ? input.icon : seed.icon ?? null;
  const color = input.color !== undefined ? input.color : seed.color ?? null;
  const visibility: Visibility = input.visibility ?? 'family';
  const defaultView = input.defaultView ?? seed.defaultView ?? (kind === 'project' ? 'board' : 'list');
  const sortMode = input.sortMode ?? seed.sortMode ?? 'manual';
  const blueprint = parseBlueprint(input.blueprint ?? seed.blueprint ?? { columns: [], tasks: [], customFields: [] });

  const now = isoNow();
  const res = await db.execute({
    sql: `INSERT INTO templates
            (title, description, category, kind, icon, color, visibility, owner_user_id, default_view, sort_mode, source_builtin_id, blueprint_json, position, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      title,
      description,
      category,
      kind,
      icon,
      color,
      visibility,
      userId,
      defaultView,
      sortMode,
      sourceBuiltinId,
      JSON.stringify(blueprint),
      input.position ?? 0,
      now,
      now,
    ],
  });

  const fresh = await db.execute({ sql: 'SELECT * FROM templates WHERE id = ?', args: [res.lastInsertRowid] });
  const record = customTemplateShape(fresh.rows[0]);
  await recordActivity(db, {
    actorUserId: userId,
    action: 'template.created',
    entityType: 'template',
    entityId: res.lastInsertRowid,
    summary: `created the template “${title}”`,
    visibility,
    ownerUserId: userId,
    metadata: { title, kind, sourceBuiltinId },
  });
  return record;
}

export interface UpdateTemplateInput {
  title?: string;
  description?: string | null;
  category?: string | null;
  kind?: 'list' | 'project';
  icon?: string | null;
  color?: string | null;
  visibility?: Visibility;
  defaultView?: 'list' | 'board';
  sortMode?: SortMode;
  position?: number;
  blueprint?: TemplateBlueprint;
}

/**
 * Update a visible custom template. Built-ins are read-only (403). Only the
 * owner may flip `visibility`; doing so re-syncs the activity stream so a title
 * that was once family-visible does not leak after the template goes private.
 */
export async function updateCustomTemplate(
  db: SqliteFacade,
  userId: string,
  id: string,
  patch: UpdateTemplateInput,
): Promise<TemplateRecord> {
  if (findBuiltinTemplate(id)) {
    throw new TemplateError(403, 'Built-in templates cannot be edited. Copy it to a custom template first.');
  }
  const numeric = numericId(id);
  if (numeric === null) throw new TemplateError(404, 'Template not found');
  const existing = await db.execute({ sql: 'SELECT * FROM templates WHERE id = ? LIMIT 1', args: [numeric] });
  const row = existing.rows[0] as any;
  if (!row) throw new TemplateError(404, 'Template not found');
  if (row.visibility !== 'family' && row.owner_user_id !== userId) {
    throw new TemplateError(404, 'Template not found');
  }

  const flipsVisibility = patch.visibility !== undefined && patch.visibility !== row.visibility;
  if (flipsVisibility && row.owner_user_id !== userId) {
    throw new TemplateError(403, 'Only the template owner can change its visibility.');
  }

  const sets: string[] = [];
  const args: unknown[] = [];
  const set = (col: string, value: unknown) => {
    sets.push(`${col} = ?`);
    args.push(value);
  };
  if (patch.title !== undefined) set('title', patch.title);
  if (patch.description !== undefined) set('description', patch.description ?? null);
  if (patch.category !== undefined) set('category', patch.category ?? null);
  if (patch.kind !== undefined) set('kind', patch.kind);
  if (patch.icon !== undefined) set('icon', patch.icon ?? null);
  if (patch.color !== undefined) set('color', patch.color ?? null);
  if (patch.visibility !== undefined) set('visibility', patch.visibility);
  if (patch.defaultView !== undefined) set('default_view', patch.defaultView);
  if (patch.sortMode !== undefined) set('sort_mode', patch.sortMode);
  if (patch.position !== undefined) set('position', patch.position);
  if (patch.blueprint !== undefined) set('blueprint_json', JSON.stringify(parseBlueprint(patch.blueprint)));
  set('updated_at', isoNow());
  args.push(numeric);
  await db.execute({ sql: `UPDATE templates SET ${sets.join(', ')} WHERE id = ?`, args });

  const nextVisibility: Visibility = patch.visibility ?? (row.visibility as Visibility);
  if (flipsVisibility) {
    await syncActivityVisibility(db, 'template', numeric, nextVisibility, String(row.owner_user_id));
  }
  const title = patch.title ?? String(row.title);
  await recordActivity(db, {
    actorUserId: userId,
    action: flipsVisibility ? 'template.visibility_changed' : 'template.updated',
    entityType: 'template',
    entityId: numeric,
    summary: flipsVisibility
      ? `made the template “${title}” ${nextVisibility === 'private' ? 'private' : 'shared with the family'}`
      : `updated the template “${title}”`,
    visibility: nextVisibility,
    ownerUserId: String(row.owner_user_id),
    metadata: { title },
  });

  const fresh = await db.execute({ sql: 'SELECT * FROM templates WHERE id = ?', args: [numeric] });
  return customTemplateShape(fresh.rows[0]);
}

/** Delete a visible custom template. Built-ins are read-only (403). */
export async function deleteCustomTemplate(db: SqliteFacade, userId: string, id: string): Promise<void> {
  if (findBuiltinTemplate(id)) {
    throw new TemplateError(403, 'Built-in templates cannot be deleted.');
  }
  const numeric = numericId(id);
  if (numeric === null) throw new TemplateError(404, 'Template not found');
  const existing = await db.execute({ sql: 'SELECT * FROM templates WHERE id = ? LIMIT 1', args: [numeric] });
  const row = existing.rows[0] as any;
  if (!row) throw new TemplateError(404, 'Template not found');
  if (row.visibility !== 'family' && row.owner_user_id !== userId) {
    throw new TemplateError(404, 'Template not found');
  }
  if (row.visibility === 'private' && row.owner_user_id !== userId) {
    throw new TemplateError(403, 'Only the owner can delete this template.');
  }

  // ON DELETE SET NULL on lists/projects.source_template_id keeps every
  // previously instantiated container intact.
  await db.execute({ sql: 'DELETE FROM templates WHERE id = ?', args: [numeric] });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'template.deleted',
    entityType: 'template',
    entityId: numeric,
    summary: `deleted the template “${row.title}”`,
    visibility: row.visibility === 'private' ? 'private' : 'family',
    ownerUserId: String(row.owner_user_id),
    metadata: { title: row.title },
  });
}

/** Copy any built-in or visible custom template into a new editable template. */
export async function duplicateTemplate(
  db: SqliteFacade,
  userId: string,
  sourceId: string,
  options: { title?: string; visibility?: Visibility } = {},
): Promise<TemplateRecord> {
  const source = await getTemplateById(db, userId, sourceId);
  if (!source) throw new TemplateError(404, 'Template not found');
  return createCustomTemplate(db, userId, {
    title: options.title ?? `${source.title} copy`,
    description: source.description,
    category: source.category,
    kind: source.kind,
    icon: source.icon,
    color: source.color,
    visibility: options.visibility ?? 'family',
    defaultView: source.defaultView,
    sortMode: source.sortMode,
    sourceBuiltinId: source.isBuiltIn ? source.id : source.sourceBuiltinId,
    blueprint: source.blueprint,
  });
}

export interface InstantiateOptions {
  title?: string;
  visibility?: Visibility;
  /** `YYYY-MM-DD`; blueprint `dueOffsetDays` are resolved against it. */
  anchorDate?: string | null;
}

export interface InstantiatedContainer {
  kind: 'list' | 'project';
  container: Record<string, unknown>;
  tasks: Array<Record<string, unknown>>;
}

/**
 * Stamp out a live list or project from a template inside one transaction:
 * the container, its columns, every task (unchecked) and every subtask. Custom
 * templates link the new container back via `source_template_id`; built-ins
 * leave it null.
 */
export async function instantiateTemplate(
  db: SqliteFacade,
  userId: string,
  templateId: string,
  options: InstantiateOptions = {},
): Promise<InstantiatedContainer> {
  const template = await getTemplateById(db, userId, templateId);
  if (!template) throw new TemplateError(404, 'Template not found');

  const visibility: Visibility = options.visibility ?? template.visibility ?? 'family';
  const title = options.title ?? template.title;
  const anchorDate = options.anchorDate ?? null;
  const sourceTemplateId = template.isBuiltIn ? null : Number(template.id);
  const blueprint = template.blueprint;

  const columns: Array<ColumnInput | string> =
    blueprint.columns.length > 0
      ? blueprint.columns.map((column, index) => ({
          title: column.title,
          color: column.color ?? null,
          wipLimit: column.wipLimit ?? null,
          role: column.role ?? 'default',
          position: column.position ?? index,
        }))
      : template.kind === 'project'
        ? [...DEFAULT_PROJECT_COLUMNS]
        : [...DEFAULT_LIST_COLUMNS];

  return db.transaction(async () => {
    // Ensure every custom field declared by the blueprint exists and is usable
    // at `visibility`: reuse a matching visible field when compatible, else
    // create a new one inside this transaction.
    const fieldIdByKey = new Map<string, { id: number; fieldType: TemplateCustomField['fieldType'] }>();
    const attachedFieldIds: number[] = [];
    if (blueprint.customFields.length > 0) {
      const existingRes = await db.execute({
        sql: `SELECT * FROM custom_fields
              WHERE (visibility = 'family' OR owner_user_id = ?)
              ORDER BY position, id`,
        args: [userId],
      });
      const existing = existingRes.rows.map((r) => customFieldShape(r));
      const allKeysRes = await db.execute({ sql: 'SELECT key FROM custom_fields', args: [] });
      const usedKeys = new Set(allKeysRes.rows.map((r: any) => String(r.key).toLowerCase()));
      const now = isoNow();

      for (const spec of blueprint.customFields) {
        const wantedKey = slugifyFieldKey(spec.key || spec.name);
        const match = existing.find(
          (f) =>
            f.key.toLowerCase() === wantedKey &&
            f.fieldType === spec.fieldType &&
            (visibility === 'private' || f.visibility === 'family'),
        );
        if (match) {
          fieldIdByKey.set(spec.key.toLowerCase(), { id: match.id, fieldType: match.fieldType });
          attachedFieldIds.push(match.id);
          continue;
        }
        let finalKey = wantedKey;
        if (usedKeys.has(finalKey)) {
          for (let i = 2; i < 1000; i += 1) {
            const candidate = `${wantedKey}_${i}`;
            if (!usedKeys.has(candidate)) {
              finalKey = candidate;
              break;
            }
          }
        }
        usedKeys.add(finalKey);
        const ins = await db.execute({
          sql: `INSERT INTO custom_fields (key, name, field_type, visibility, owner_user_id, position, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [finalKey, spec.name, spec.fieldType, visibility, userId, attachedFieldIds.length, now, now],
        });
        const newId = ins.lastInsertRowid;
        fieldIdByKey.set(spec.key.toLowerCase(), { id: newId, fieldType: spec.fieldType });
        attachedFieldIds.push(newId);
      }
    }

    const customFieldIds = normalizeCustomFieldIds(attachedFieldIds);

    const containerId =
      template.kind === 'project'
        ? await createProject(db, {
            title,
            description: template.description,
            icon: template.icon,
            color: template.color,
            visibility,
            ownerUserId: userId,
            defaultView: template.defaultView,
            sortMode: template.sortMode,
            customFieldIds,
            columns,
            sourceTemplateId,
          })
        : await createList(db, {
            title,
            icon: template.icon,
            color: template.color,
            visibility,
            ownerUserId: userId,
            defaultView: template.defaultView,
            sortMode: template.sortMode,
            customFieldIds,
            columns,
            sourceTemplateId,
          });

    const createdColumns = (
      await db.execute({
        sql:
          template.kind === 'project'
            ? 'SELECT * FROM board_columns WHERE project_id = ? ORDER BY position, id'
            : 'SELECT * FROM board_columns WHERE list_id = ? ORDER BY position, id',
        args: [containerId],
      })
    ).rows.map((r) => columnShape(r));

    let position = 0;
    for (const task of blueprint.tasks) {
      const columnId = resolveColumnId(template.kind, createdColumns, task.columnIndex ?? null);
      const dueDate =
        anchorDate && task.dueOffsetDays !== null && task.dueOffsetDays !== undefined
          ? addDaysToIsoDate(anchorDate, task.dueOffsetDays)
          : null;
      const mappedCustomFields: CustomFieldValues = {};
      for (const [k, rawVal] of Object.entries(task.customFields ?? {})) {
        const def = fieldIdByKey.get(k.toLowerCase());
        if (!def) continue;
        const coerced = coerceCustomFieldValue(def.fieldType, rawVal);
        if (coerced.ok && coerced.value !== null) {
          mappedCustomFields[String(def.id)] = coerced.value;
        }
      }
      const taskId = await createTask(db, {
        title: task.title,
        listId: template.kind === 'list' ? containerId : null,
        projectId: template.kind === 'project' ? containerId : null,
        columnId,
        notes: task.notes ?? null,
        visibility,
        ownerUserId: userId,
        priority: task.priority,
        labels: task.labels,
        customFields: mappedCustomFields,
        dueDate,
        completed: false,
        position,
      });
      let subtaskPosition = 0;
      for (const sub of task.subtasks) {
        await createSubtask(db, taskId, sub.title, sub.position ?? subtaskPosition);
        subtaskPosition += 1;
      }
      position += 1;
    }

    const container = await shapedContainer(db, template.kind, containerId);
    const tasks = await tasksForContainer(db, template.kind, containerId);
    await recordActivity(db, {
      actorUserId: userId,
      action: template.kind === 'project' ? 'project.created' : 'list.created',
      entityType: template.kind,
      entityId: containerId,
      summary: `created the ${template.kind} “${title}”`,
      visibility,
      ownerUserId: userId,
      metadata: {
        title,
        fromTemplateId: template.id,
        fromTemplateTitle: template.title,
        taskCount: tasks.length,
      },
    });
    return { kind: template.kind, container, tasks };
  });
}

// ---------------------------------------------------------------------------
// Extract a blueprint out of an existing container, and diff two blueprints
// ---------------------------------------------------------------------------

export interface ExtractResult {
  container: Record<string, unknown>;
  blueprint: TemplateBlueprint;
}

/**
 * Snapshot a visible list/project into a blueprint, stripping all transient run
 * state (completion, assignees, My Day, stars, due dates).
 *
 * PRIVACY: when `targetVisibility === 'family'` the task read additionally
 * requires `visibility = 'family'`, so a private task living inside a shared
 * container can never leak into a family template.
 */
export async function extractBlueprintFromContainer(
  db: SqliteFacade,
  userId: string,
  containerKind: 'list' | 'project',
  containerId: number,
  targetVisibility: Visibility,
  includeCompleted = true,
): Promise<ExtractResult> {
  const table = containerKind === 'project' ? 'projects' : 'lists';
  const containerRes = await db.execute({
    sql: `SELECT * FROM ${table}
          WHERE id = ? AND deleted_at IS NULL AND (visibility = 'family' OR owner_user_id = ?)
          LIMIT 1`,
    args: [containerId, userId],
  });
  const containerRow = containerRes.rows[0] as any;
  if (!containerRow) {
    throw new TemplateError(404, `${containerKind === 'project' ? 'Project' : 'List'} not found`);
  }
  const container =
    containerKind === 'project' ? projectShape(containerRow) : listShape(containerRow);

  const columnsRes = await db.execute({
    sql:
      containerKind === 'project'
        ? 'SELECT * FROM board_columns WHERE project_id = ? ORDER BY position, id'
        : 'SELECT * FROM board_columns WHERE list_id = ? ORDER BY position, id',
    args: [containerId],
  });
  const columnIndexById = new Map<number, number>();
  const columns: TemplateColumn[] = columnsRes.rows.map((row: any, index) => {
    columnIndexById.set(Number(row.id), index);
    return {
      title: String(row.title),
      color: row.color ?? null,
      wipLimit: row.wip_limit === null || row.wip_limit === undefined ? null : Number(row.wip_limit),
      role: columnRoleFrom(row.role),
      position: index,
    };
  });

  const where = [
    containerKind === 'project' ? 'project_id = ?' : 'list_id = ?',
    "(visibility = 'family' OR owner_user_id = ?)",
  ];
  const args: unknown[] = [containerId, userId];
  if (targetVisibility === 'family') where.push("visibility = 'family'");
  if (!includeCompleted) where.push('completed = 0');

  const taskRes = await db.execute({
    sql: `SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY position, id`,
    args,
  });
  const subtasks = await fetchSubtasks(db, taskRes.rows.map((r: any) => Number(r.id)));
  const subtasksByTask = new Map<number, TemplateSubtask[]>();
  for (const row of subtasks.rows as any[]) {
    const taskId = Number(row.task_id);
    const arr = subtasksByTask.get(taskId) ?? [];
    arr.push({ title: String(row.title), position: Number(row.position ?? 0) });
    subtasksByTask.set(taskId, arr);
  }

  // Snapshot attached custom fields into portable `{ key, name, fieldType }`
  // definitions. A family template never snapshots private custom fields.
  const fieldRes = await db.execute({
    sql: `SELECT * FROM custom_fields
          WHERE (visibility = 'family' OR owner_user_id = ?)
          ORDER BY position, id`,
    args: [userId],
  });
  const visibleFields = fieldRes.rows
    .map((r) => customFieldShape(r))
    .filter((f) => targetVisibility === 'private' || f.visibility === 'family');
  const visibleFieldById = new Map(visibleFields.map((f) => [f.id, f]));
  const containerFieldIds = normalizeCustomFieldIds(container.customFieldIds);
  const blueprintCustomFields: TemplateCustomField[] = [];
  const snapshotKeyById = new Map<string, string>();
  for (const id of containerFieldIds) {
    const def = visibleFieldById.get(id);
    if (!def) continue;
    blueprintCustomFields.push({ key: def.key, name: def.name, fieldType: def.fieldType });
    snapshotKeyById.set(String(def.id), def.key);
  }

  const tasks: TemplateTask[] = taskRes.rows.map((row: any) => {
    const rawValues = normalizeCustomFieldValues(
      typeof row.custom_fields_json === 'string'
        ? (() => {
            try {
              return JSON.parse(row.custom_fields_json);
            } catch {
              return {};
            }
          })()
        : row.custom_fields_json,
    );
    const portableValues: CustomFieldValues = {};
    for (const [idKey, val] of Object.entries(rawValues)) {
      const portableKey = snapshotKeyById.get(idKey);
      if (portableKey) portableValues[portableKey] = val;
    }
    return {
      title: String(row.title),
      notes: row.notes ?? null,
      priority: normalizePriority(row.priority),
      labels: parseLabels(row.labels_json),
      customFields: portableValues,
      columnIndex:
        row.column_id === null || row.column_id === undefined
          ? null
          : columnIndexById.get(Number(row.column_id)) ?? null,
      dueOffsetDays: null,
      subtasks: subtasksByTask.get(Number(row.id)) ?? [],
    };
  });

  return {
    container,
    blueprint: {
      columns,
      tasks,
      customFields: blueprintCustomFields,
    },
  };
}

export interface BlueprintDiff {
  added: number;
  removed: number;
  updated: number;
  totalTasks: number;
  addedTitles: string[];
  removedTitles: string[];
  updatedTitles: string[];
}

function normalizedTitle(task: TemplateTask): string {
  return task.title.trim().toLowerCase();
}

function taskSignature(task: TemplateTask): string {
  return JSON.stringify({
    notes: task.notes ?? null,
    priority: task.priority,
    labels: [...task.labels].map((l) => l.toLowerCase()).sort(),
    columnIndex: task.columnIndex ?? null,
    subtasks: task.subtasks.map((s) => s.title.trim().toLowerCase()),
  });
}

function groupByTitle(tasks: TemplateTask[]): Map<string, TemplateTask[]> {
  const map = new Map<string, TemplateTask[]>();
  for (const task of tasks) {
    const key = normalizedTitle(task);
    const arr = map.get(key) ?? [];
    arr.push(task);
    map.set(key, arr);
  }
  return map;
}

/**
 * A human-friendly summary of how `after` differs from `before`: net task
 * additions/removals plus in-place edits, matched on normalized title.
 */
export function diffBlueprints(before: TemplateBlueprint, after: TemplateBlueprint): BlueprintDiff {
  const beforeGroups = groupByTitle(before.tasks);
  const afterGroups = groupByTitle(after.tasks);
  const keys = new Set<string>([...beforeGroups.keys(), ...afterGroups.keys()]);

  const result: BlueprintDiff = {
    added: 0,
    removed: 0,
    updated: 0,
    totalTasks: after.tasks.length,
    addedTitles: [],
    removedTitles: [],
    updatedTitles: [],
  };

  for (const key of keys) {
    const beforeTasks = beforeGroups.get(key) ?? [];
    const afterTasks = afterGroups.get(key) ?? [];

    const paired = Math.min(beforeTasks.length, afterTasks.length);
    for (let i = 0; i < paired; i++) {
      if (taskSignature(beforeTasks[i]!) !== taskSignature(afterTasks[i]!)) {
        result.updated += 1;
        result.updatedTitles.push(afterTasks[i]!.title);
      }
    }
    for (let i = paired; i < afterTasks.length; i++) {
      result.added += 1;
      result.addedTitles.push(afterTasks[i]!.title);
    }
    for (let i = paired; i < beforeTasks.length; i++) {
      result.removed += 1;
      result.removedTitles.push(beforeTasks[i]!.title);
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// "Save as template" / "Update template" from a container
// ---------------------------------------------------------------------------

export interface SaveContainerInput {
  containerKind: 'list' | 'project';
  containerId: number;
  title?: string;
  description?: string | null;
  category?: string | null;
  visibility?: Visibility;
  /** Seasonal lists are usually saved once most tasks are checked off. */
  includeCompleted?: boolean;
  /** Link the source container back to the new template (default true). */
  linkContainer?: boolean;
  icon?: string | null;
  color?: string | null;
  defaultView?: 'list' | 'board';
  sortMode?: SortMode;
}

/**
 * Snapshot a visible container into a new custom template. When
 * `linkContainer` is not false, the source container's `source_template_id`
 * points at the new template so its `•••` menu can offer "Update template".
 */
export async function saveContainerAsTemplate(
  db: SqliteFacade,
  userId: string,
  input: SaveContainerInput,
): Promise<TemplateRecord> {
  const table = input.containerKind === 'project' ? 'projects' : 'lists';
  const peek = await db.execute({
    sql: `SELECT visibility FROM ${table}
          WHERE id = ? AND deleted_at IS NULL AND (visibility = 'family' OR owner_user_id = ?)
          LIMIT 1`,
    args: [input.containerId, userId],
  });
  const peekRow = peek.rows[0] as any;
  if (!peekRow) {
    throw new TemplateError(404, `${input.containerKind === 'project' ? 'Project' : 'List'} not found`);
  }
  // Default to the container's own visibility so a private list is never
  // silently captured as a family-shared template.
  const visibility: Visibility = input.visibility ?? (peekRow.visibility === 'private' ? 'private' : 'family');

  const { container, blueprint } = await extractBlueprintFromContainer(
    db,
    userId,
    input.containerKind,
    input.containerId,
    visibility,
    input.includeCompleted ?? true,
  );

  const title = input.title ?? String(container.title);
  const template = await createCustomTemplate(db, userId, {
    title,
    description: input.description !== undefined ? input.description : (container.description as string | null) ?? null,
    category: input.category ?? null,
    kind: input.containerKind,
    icon: input.icon !== undefined ? input.icon : (container.icon as string | null) ?? null,
    color: input.color !== undefined ? input.color : (container.color as string | null) ?? null,
    visibility,
    defaultView: input.defaultView ?? (container.defaultView as 'list' | 'board'),
    sortMode: input.sortMode ?? (container.sortMode as SortMode) ?? 'manual',
    blueprint,
  });

  if (input.linkContainer !== false) {
    await db.execute({
      sql: `UPDATE ${table} SET source_template_id = ?, updated_at = ? WHERE id = ?`,
      args: [Number(template.id), isoNow(), input.containerId],
    });
  }

  await recordActivity(db, {
    actorUserId: userId,
    action: 'template.saved_from_container',
    entityType: 'template',
    entityId: Number(template.id),
    summary: `saved the ${input.containerKind} “${container.title}” as a template`,
    visibility,
    ownerUserId: userId,
    metadata: { title, containerKind: input.containerKind, containerId: input.containerId },
  });
  return template;
}

export interface SyncTemplateInput {
  containerKind: 'list' | 'project';
  containerId: number;
  includeCompleted?: boolean;
  /** Compute and return the diff without writing. */
  dryRun?: boolean;
}

export interface SyncTemplateResult {
  diff: BlueprintDiff;
  template: TemplateRecord;
  dryRun: boolean;
}

/**
 * Refresh a custom template's blueprint from a visible container. `dryRun`
 * returns the exact diff the write would apply, so the UI confirmation modal
 * matches the write byte-for-byte.
 */
export async function syncTemplateFromContainer(
  db: SqliteFacade,
  userId: string,
  templateId: string,
  input: SyncTemplateInput,
): Promise<SyncTemplateResult> {
  const template = await getTemplateById(db, userId, templateId);
  if (!template) throw new TemplateError(404, 'Template not found');
  if (template.isBuiltIn) {
    throw new TemplateError(403, 'Built-in templates cannot be updated. Copy it to a custom template first.');
  }
  const numeric = Number(template.id);
  const existing = await db.execute({ sql: 'SELECT * FROM templates WHERE id = ? LIMIT 1', args: [numeric] });
  const row = existing.rows[0] as any;
  if (!row) throw new TemplateError(404, 'Template not found');
  if (row.visibility !== 'family' && row.owner_user_id !== userId) {
    throw new TemplateError(404, 'Template not found');
  }

  const { container, blueprint } = await extractBlueprintFromContainer(
    db,
    userId,
    input.containerKind,
    input.containerId,
    row.visibility as Visibility,
    input.includeCompleted ?? true,
  );
  const diff = diffBlueprints(template.blueprint, blueprint);

  if (input.dryRun) {
    return { diff, template, dryRun: true };
  }

  await db.execute({
    sql: 'UPDATE templates SET blueprint_json = ?, sort_mode = ?, updated_at = ? WHERE id = ?',
    args: [JSON.stringify(blueprint), (container.sortMode as SortMode) ?? 'manual', isoNow(), numeric],
  });
  const fresh = await db.execute({ sql: 'SELECT * FROM templates WHERE id = ?', args: [numeric] });
  const updated = customTemplateShape(fresh.rows[0]);
  await recordActivity(db, {
    actorUserId: userId,
    action: 'template.updated_from_container',
    entityType: 'template',
    entityId: numeric,
    summary: `updated the template “${updated.title}” from the ${input.containerKind} “${container.title}”`,
    visibility: updated.visibility,
    ownerUserId: String(row.owner_user_id),
    metadata: { containerKind: input.containerKind, containerId: input.containerId, diff },
  });
  return { diff, template: updated, dryRun: false };
}
