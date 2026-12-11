// mcp/tools.ts
// The CribList tool catalog. Every tool is a thin shell over an existing
// /api/v1 route (see mcp/caller.ts): the MCP call acts as the token's user, so
// validation, ownership and the `(visibility = 'family' OR owner_user_id =
// userId)` privacy boundary are the web app's, unchanged.
//
// A read-only token is refused every mutating tool; a token minted without
// private access only ever sees and touches `family`-visible items.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  McpScopeError,
  type BootstrapData,
  type RouteColumn,
  type RouteContainer,
  type RouteTask,
  type SortMode,
  type ToolContext,
  fetchBootstrap,
  jsonResult,
  todayIso,
  toolError,
  withWrite,
} from './tool-kit';
import { callFamilyRoute } from './caller';
import { templateBlueprintSchema } from '../templates';
import { computeAvailability } from '../calendar-sync';
import { CUSTOM_FIELD_TYPES } from '../workspace-core';
import type { RouteCustomField } from './tool-kit';

const VISIBILITY = z.enum(['private', 'family']);
const PRIORITY = z.enum(['low', 'normal', 'high', 'urgent']);
const VIEW = z.enum(['list', 'board']);
const KIND = z.enum(['list', 'project']);
const SMART_VIEW = z.enum(['my_day', 'starred', 'inbox', 'assigned', 'upcoming']);
const SORT_MODE = z.enum(['manual', 'label', 'due', 'priority', 'alpha']);
const CUSTOM_FIELD_TYPE = z.enum(CUSTOM_FIELD_TYPES);
const CUSTOM_FIELD_VALUE = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

const READ = { readOnlyHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false } as const;
const UPDATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true } as const;

// ---------------------------------------------------------------------------
// Snapshot helpers — everything operates on the same bootstrap the web app uses
// ---------------------------------------------------------------------------

function allContainers(bootstrap: BootstrapData): Array<{ kind: 'list' | 'project'; container: RouteContainer }> {
  return [
    ...bootstrap.projects.map((container) => ({ kind: 'project' as const, container })),
    ...bootstrap.lists.map((container) => ({ kind: 'list' as const, container })),
  ];
}

/** The columns a task may move between: its list's and/or its project's. */
function columnsForTask(bootstrap: BootstrapData, task: RouteTask): RouteColumn[] {
  const out: RouteColumn[] = [];
  const seen = new Set<number>();
  const add = (columns: RouteColumn[] | undefined) => {
    for (const column of columns ?? []) {
      if (!seen.has(column.id)) {
        seen.add(column.id);
        out.push(column);
      }
    }
  };
  if (task.listId !== null) add(bootstrap.lists.find((l) => l.id === task.listId)?.columns);
  if (task.projectId !== null) add(bootstrap.projects.find((p) => p.id === task.projectId)?.columns);
  return out;
}

function columnsForParent(
  bootstrap: BootstrapData,
  listId: number | null,
  projectId: number | null,
): RouteColumn[] {
  const out: RouteColumn[] = [];
  const seen = new Set<number>();
  const add = (columns: RouteColumn[] | undefined) => {
    for (const column of columns ?? []) {
      if (!seen.has(column.id)) {
        seen.add(column.id);
        out.push(column);
      }
    }
  };
  if (listId !== null) add(bootstrap.lists.find((l) => l.id === listId)?.columns);
  if (projectId !== null) add(bootstrap.projects.find((p) => p.id === projectId)?.columns);
  return out;
}

function findColumnByTitle(columns: RouteColumn[], title: string): RouteColumn | undefined {
  const wanted = title.trim().toLowerCase();
  return columns.find((c) => c.title.trim().toLowerCase() === wanted);
}

/** The visibility a task would inherit from its parent (Inbox defaults to private). */
function parentVisibility(
  bootstrap: BootstrapData,
  listId: number | null,
  projectId: number | null,
): 'private' | 'family' {
  if (listId !== null) {
    const list = bootstrap.lists.find((l) => l.id === listId);
    if (list) return list.visibility;
  }
  if (projectId !== null) {
    const project = bootstrap.projects.find((p) => p.id === projectId);
    if (project) return project.visibility;
  }
  return 'private';
}

function taskMatchesQuery(task: RouteTask, query: string): boolean {
  const needle = query.toLowerCase();
  return (
    task.title.toLowerCase().includes(needle) ||
    (task.notes ?? '').toLowerCase().includes(needle) ||
    (task.labels ?? []).some((label) => label.toLowerCase().includes(needle)) ||
    (task.subtasks ?? []).some((subtask) => subtask.title.toLowerCase().includes(needle))
  );
}

/** The facet key of a `key:value` label, lowercased, or null for a plain label. */
function labelFacetKey(label: string): string | null {
  const idx = label.indexOf(':');
  if (idx <= 0) return null;
  return label.slice(0, idx).trim().toLowerCase() || null;
}

/**
 * Faceted label matching, mirroring the web board: plain labels are OR-matched
 * among themselves (a single backwards-compatible group), and each `key:` forms
 * its own group that is OR within and AND across. An empty filter passes all.
 */
function taskMatchesLabelFilter(task: RouteTask, wanted: string[]): boolean {
  if (wanted.length === 0) return true;
  const labels = new Set((task.labels ?? []).map((l) => l.trim().toLowerCase()).filter(Boolean));
  const plain = new Set<string>();
  const facets = new Map<string, Set<string>>();
  for (const raw of wanted) {
    const clean = raw.trim().toLowerCase();
    if (!clean) continue;
    const key = labelFacetKey(clean);
    if (key === null) plain.add(clean);
    else {
      const set = facets.get(key) ?? new Set<string>();
      set.add(clean);
      facets.set(key, set);
    }
  }
  if (plain.size > 0 && ![...plain].some((l) => labels.has(l))) return false;
  for (const values of facets.values()) {
    if (![...values].some((l) => labels.has(l))) return false;
  }
  return true;
}

/** All custom fields the MCP token is allowed to see (respecting `allowPrivate`). */
function visibleCustomFields(bootstrap: BootstrapData, ctx: ToolContext): RouteCustomField[] {
  return (bootstrap.customFields ?? []).filter((f) => ctx.allowPrivate || f.visibility === 'family');
}

/**
 * Resolve agent-supplied `custom_fields` keys (id string, slug `key`, or
 * case-insensitive display `name`) into canonical stringified field IDs,
 * enforcing `allowPrivate`.
 */
function resolveMcpCustomFields(
  fields: RouteCustomField[],
  raw: Record<string, string | number | boolean | null>,
): Record<string, string | number | boolean | null> {
  const byId = new Map(fields.map((f) => [String(f.id), f]));
  const byKey = new Map(fields.map((f) => [f.key.toLowerCase(), f]));
  const byName = new Map(fields.map((f) => [f.name.trim().toLowerCase(), f]));
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    const clean = k.trim().toLowerCase();
    const match = byId.get(k) ?? byKey.get(clean) ?? byName.get(clean);
    if (!match) {
      throw new McpScopeError(
        `Custom field "${k}" was not found. Call list_custom_fields or create_custom_field first.`,
      );
    }
    out[String(match.id)] = v;
  }
  return out;
}

/** A map of every visible column id -> its route shape. */
function columnsById(bootstrap: BootstrapData): Map<number, RouteColumn> {
  const map = new Map<number, RouteColumn>();
  for (const container of [...bootstrap.projects, ...bootstrap.lists]) {
    for (const column of container.columns ?? []) map.set(column.id, column);
  }
  return map;
}

/** Fetch each task's full comment thread through the comments route. */
async function fetchCommentsForTasks(
  ctx: ToolContext,
  taskIds: number[],
): Promise<Map<number, Array<Record<string, unknown>>>> {
  const entries = await Promise.all(
    taskIds.map(async (id) => {
      const res = await callFamilyRoute<{ comments: Array<Record<string, unknown>> }>({
        ...ctx,
        path: `/api/v1/tasks/${id}/comments`,
        tool: 'task_comments',
      });
      return [id, res.comments ?? []] as const;
    }),
  );
  return new Map(entries);
}

/** A case-insensitive label key: trimmed and lowercased, so `Costco`/`costco` merge. */
function labelKey(label: string): string {
  return label.trim().toLowerCase();
}

/**
 * Distinct labels in stable first-seen display casing, case-insensitively
 * deduped and sorted A–Z. Used for container summaries so an agent reuses the
 * household's exact store name rather than inventing a near-duplicate.
 */
function distinctLabels(labels: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of labels) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = labelKey(clean);
    if (!seen.has(key)) seen.set(key, clean);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** The distinct labels of the visible tasks that live in one container. */
function labelsForContainer(tasks: RouteTask[], kind: 'list' | 'project', id: number): string[] {
  const labels: string[] = [];
  for (const task of tasks) {
    const inContainer = kind === 'project' ? task.projectId === id : task.listId === id;
    if (inContainer) labels.push(...(task.labels ?? []));
  }
  return distinctLabels(labels);
}

/**
 * Fold additive/subtractive label edits onto a task's current labels:
 * removals are case-insensitive, and an add that duplicates an existing
 * label (ignoring case) is skipped so no near-duplicate is created.
 */
function mergeLabels(current: string[], add: string[], remove: string[]): string[] {
  const removeSet = new Set(remove.map(labelKey));
  const out = current.filter((label) => !removeSet.has(labelKey(label)));
  const present = new Set(out.map(labelKey));
  for (const raw of add) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = labelKey(clean);
    if (present.has(key)) continue;
    present.add(key);
    out.push(clean);
  }
  return out;
}

/** The first label A–Z (case-insensitive); unlabeled sorts after every label. */
function primaryLabelKey(task: RouteTask): string {
  const labels = distinctLabels(task.labels ?? []);
  return labels.length > 0 ? labelKey(labels[0] as string) : '\uffff';
}

function byPositionThenId(a: RouteTask, b: RouteTask): number {
  return a.position - b.position || a.id - b.id;
}

/** Order tasks by the requested sort mode, always tie-breaking by `position, id`. */
function compareTasks(a: RouteTask, b: RouteTask, mode: SortMode): number {
  switch (mode) {
    case 'label': {
      const ak = primaryLabelKey(a);
      const bk = primaryLabelKey(b);
      if (ak !== bk) return ak < bk ? -1 : 1;
      return byPositionThenId(a, b);
    }
    case 'due': {
      const ad = a.dueDate ?? '9999-12-31';
      const bd = b.dueDate ?? '9999-12-31';
      if (ad !== bd) return ad < bd ? -1 : 1;
      return byPositionThenId(a, b);
    }
    case 'priority': {
      const ar = PRIORITY_RANK[a.priority] ?? 2;
      const br = PRIORITY_RANK[b.priority] ?? 2;
      if (ar !== br) return ar - br;
      return byPositionThenId(a, b);
    }
    case 'alpha': {
      const at = a.title.toLowerCase();
      const bt = b.title.toLowerCase();
      if (at !== bt) return at < bt ? -1 : 1;
      return byPositionThenId(a, b);
    }
    default:
      return byPositionThenId(a, b);
  }
}

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

/**
 * `criblist://family/export` — the family's visible data as JSON, the same
 * payload as Settings → Data → Export. It goes through the export route, so the
 * token's user decides the visibility filter; an agent never sees more than the
 * person whose token it holds.
 */
export function registerResources(server: McpServer, ctx: ToolContext): void {
  server.registerResource(
    'family-export',
    'criblist://family/export',
    {
      title: 'Family export',
      description:
        "The whole family's visible data as JSON, filtered by the caller's visibility — the same payload as Settings → Data → Export.",
      mimeType: 'application/json',
    },
    async (uri) => {
      const payload = await callFamilyRoute({
        ...ctx,
        path: `/api/v1/families/${ctx.familyId}/export`,
        tool: 'family_export',
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerTools(server: McpServer, ctx: ToolContext): void {
  // ── Reads ────────────────────────────────────────────────────────────────

  server.registerTool(
    'list_workspace_summary',
    {
      title: 'Workspace summary',
      description:
        "A one-call overview of the caller's workspace: smart-list counts (my_day, starred, inbox, assigned, upcoming) plus the visible projects and lists.",
      annotations: READ,
    },
    async () => {
      try {
        const bootstrap = await fetchBootstrap(ctx);
        const visibleProjects = bootstrap.projects.filter((p) => ctx.allowPrivate || p.visibility === 'family');
        const visibleLists = bootstrap.lists.filter((l) => ctx.allowPrivate || l.visibility === 'family');
        const visibleTasks = bootstrap.tasks.filter((t) => ctx.allowPrivate || t.visibility === 'family');
        const fields = visibleCustomFields(bootstrap, ctx);
        const visibleFieldIds = new Set(fields.map((f) => f.id));
        const today = todayIso();
        const open = visibleTasks.filter((t) => !t.completed);
        return jsonResult({
          counts: {
            my_day: open.filter((t) => t.myDayDate === today).length,
            starred: open.filter((t) => t.starred).length,
            inbox: open.filter((t) => t.listId === null && t.projectId === null).length,
            assigned: open.filter((t) => t.assignedToUserId === ctx.userId).length,
            upcoming: open.filter((t) => t.dueDate !== null && t.dueDate >= today).length,
          },
          customFields: fields.map((f) => ({
            id: f.id,
            key: f.key,
            name: f.name,
            fieldType: f.fieldType,
            visibility: f.visibility,
          })),
          projects: visibleProjects.map((p) => ({
            id: p.id,
            title: p.title,
            visibility: p.visibility,
            sortMode: p.sortMode ?? 'manual',
            defaultView: p.defaultView,
            customFieldIds: (p.customFieldIds ?? []).filter((id) => visibleFieldIds.has(id)),
            labels: labelsForContainer(visibleTasks, 'project', p.id),
            columns: p.columns.map((c) => c.title),
          })),
          lists: visibleLists.map((l) => ({
            id: l.id,
            title: l.title,
            visibility: l.visibility,
            projectId: l.projectId ?? null,
            sortMode: l.sortMode ?? 'manual',
            defaultView: l.defaultView,
            customFieldIds: (l.customFieldIds ?? []).filter((id) => visibleFieldIds.has(id)),
            labels: labelsForContainer(visibleTasks, 'list', l.id),
            columns: l.columns.map((c) => c.title),
          })),
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'list_containers',
    {
      title: 'List lists and projects',
      description:
        'List the visible lists and projects, each with its Kanban columns, persisted sort_mode, and the distinct labels currently used by tasks inside it. Filter by kind (list/project) and/or visibility (private/family).',
      inputSchema: {
        kind: KIND.optional().describe('Only return containers of this kind (default: both)'),
        visibility: VISIBILITY.optional().describe('Only return containers with this visibility'),
        include_archived: z.boolean().optional().describe('Include archived containers (default false)'),
      },
      annotations: READ,
    },
    async ({ kind, visibility, include_archived }) => {
      try {
        const bootstrap = await fetchBootstrap(ctx);
        const visibleTasks = bootstrap.tasks.filter((t) => ctx.allowPrivate || t.visibility === 'family');
        const visibleFieldIds = new Set(visibleCustomFields(bootstrap, ctx).map((f) => f.id));
        const containers = allContainers(bootstrap)
          .filter(({ container }) => ctx.allowPrivate || container.visibility === 'family')
          .filter(({ kind: k }) => (kind ? k === kind : true))
          .filter(({ container }) => (visibility ? container.visibility === visibility : true))
          .filter(({ container }) => (include_archived ? true : !container.archivedAt))
          .map(({ kind: k, container }) => ({
            kind: k,
            id: container.id,
            title: container.title,
            visibility: container.visibility,
            projectId: container.projectId ?? null,
            defaultView: container.defaultView,
            sortMode: container.sortMode ?? 'manual',
            customFieldIds: (container.customFieldIds ?? []).filter((id) => visibleFieldIds.has(id)),
            labels: labelsForContainer(visibleTasks, k, container.id),
            archivedAt: container.archivedAt ?? null,
            columns: container.columns.map((c) => ({
              id: c.id,
              title: c.title,
              position: c.position,
              wipLimit: c.wipLimit ?? null,
            })),
          }));
        return jsonResult({ containers, count: containers.length });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      description:
        'Search and filter tasks. Combine list_id, project_id, column_id, column_title, smart_view, completed, visibility, query (substring of title/notes), label, labels (faceted: OR within a key, AND across keys) and label_prefix (e.g. "for:"). Order with sort_by and restrict to untagged work with unlabeled_only. Set include_comments to embed each task’s feedback thread.',
      inputSchema: {
        list_id: z.number().int().positive().optional().describe('Only tasks in this list'),
        project_id: z.number().int().positive().optional().describe('Only tasks in this project'),
        column_id: z.number().int().positive().optional().describe('Only tasks in this Kanban column'),
        column_title: z.string().optional().describe('Only tasks in a column with this title (e.g. "Rejected")'),
        smart_view: SMART_VIEW.optional().describe('A smart view: my_day, starred, inbox, assigned, upcoming'),
        completed: z.boolean().optional().describe('Filter by completion (omit for both)'),
        visibility: VISIBILITY.optional().describe('Filter by visibility (private/family)'),
        query: z.string().optional().describe('Case-insensitive substring match on title, notes, labels, or subtask titles'),
        label: z.string().optional().describe('Only tasks carrying this exact label (case-insensitive)'),
        labels: z
          .array(z.string())
          .optional()
          .describe('Faceted label filter: OR within the same key (for:Mom + for:Dad), AND across different keys (for:Mom + store:Amazon); plain labels OR-match'),
        label_prefix: z.string().optional().describe('Only tasks with a label starting with this prefix, e.g. "for:" or "store:"'),
        unlabeled_only: z.boolean().optional().describe('Only tasks carrying no labels'),
        include_comments: z.boolean().optional().describe('Embed each task’s full comment thread (default false)'),
        sort_by: SORT_MODE.optional().describe(
          'Order results: manual (position), label (first label A–Z, unlabeled last), due, priority (urgent→low), alpha (title A–Z)',
        ),
        limit: z.number().int().positive().max(500).optional().describe('Max tasks to return (default 200)'),
      },
      annotations: READ,
    },
    async ({
      list_id,
      project_id,
      column_id,
      column_title,
      smart_view,
      completed,
      visibility,
      query,
      label,
      labels,
      label_prefix,
      unlabeled_only,
      include_comments,
      sort_by,
      limit,
    }) => {
      try {
        const bootstrap = await fetchBootstrap(ctx);
        const today = todayIso();
        const columns = columnsById(bootstrap);
        let tasks = bootstrap.tasks.filter((t) => ctx.allowPrivate || t.visibility === 'family');

        if (list_id !== undefined) tasks = tasks.filter((t) => t.listId === list_id);
        if (project_id !== undefined) tasks = tasks.filter((t) => t.projectId === project_id);
        if (column_id !== undefined) tasks = tasks.filter((t) => t.columnId === column_id);
        if (column_title) {
          const wanted = column_title.trim().toLowerCase();
          tasks = tasks.filter((t) => {
            const title = t.columnId !== null ? columns.get(t.columnId)?.title : undefined;
            return title ? title.trim().toLowerCase() === wanted : false;
          });
        }
        if (completed !== undefined) tasks = tasks.filter((t) => t.completed === completed);
        if (visibility !== undefined) tasks = tasks.filter((t) => t.visibility === visibility);
        if (query) tasks = tasks.filter((t) => taskMatchesQuery(t, query));
        if (label) tasks = tasks.filter((t) => t.labels.some((l) => l.toLowerCase() === label.toLowerCase()));
        if (labels && labels.length > 0) tasks = tasks.filter((t) => taskMatchesLabelFilter(t, labels));
        if (label_prefix) {
          const prefix = label_prefix.toLowerCase();
          tasks = tasks.filter((t) => (t.labels ?? []).some((l) => l.toLowerCase().startsWith(prefix)));
        }
        if (unlabeled_only) tasks = tasks.filter((t) => (t.labels ?? []).length === 0);
        if (smart_view) {
          tasks = tasks.filter((t) => {
            switch (smart_view) {
              case 'my_day':
                return !t.completed && t.myDayDate === today;
              case 'starred':
                return !t.completed && t.starred;
              case 'inbox':
                return !t.completed && t.listId === null && t.projectId === null;
              case 'assigned':
                return !t.completed && t.assignedToUserId === ctx.userId;
              case 'upcoming':
                return !t.completed && t.dueDate !== null && t.dueDate >= today;
            }
          });
        }

        if (sort_by) tasks = [...tasks].sort((a, b) => compareTasks(a, b, sort_by));

        const capped = tasks.slice(0, limit ?? 200);
        if (include_comments && capped.length > 0) {
          const commentsByTask = await fetchCommentsForTasks(
            ctx,
            capped.map((t) => t.id),
          );
          return jsonResult({
            tasks: capped.map((t) => ({ ...t, comments: commentsByTask.get(t.id) ?? [] })),
            count: capped.length,
            total: tasks.length,
          });
        }
        return jsonResult({ tasks: capped, count: capped.length, total: tasks.length });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'get_task',
    {
      title: 'Get a task',
      description:
        'Full detail for one task: its fields, subtasks, current column, assignee, and its complete comment/feedback thread.',
      inputSchema: {
        task_id: z.number().int().positive().describe('The task id'),
      },
      annotations: READ,
    },
    async ({ task_id }) => {
      try {
        const bootstrap = await fetchBootstrap(ctx);
        const task = bootstrap.tasks.find((t) => t.id === task_id);
        if (!task || (!ctx.allowPrivate && task.visibility === 'private')) {
          throw new McpScopeError(`Task ${task_id} was not found.`);
        }
        const column = columnsForTask(bootstrap, task).find((c) => c.id === task.columnId) ?? null;
        const assignee = task.assignedToUserId
          ? bootstrap.members.find((m) => m.userId === task.assignedToUserId) ?? null
          : null;
        const commentsRes = await callFamilyRoute<{ comments: Array<Record<string, unknown>> }>({
          ...ctx,
          path: `/api/v1/tasks/${task_id}/comments`,
          tool: 'get_task',
        });
        return jsonResult({
          task,
          column: column ? { id: column.id, title: column.title, role: column.role ?? 'default' } : null,
          assignee: assignee ? { id: assignee.id, name: assignee.name, email: assignee.email } : null,
          comments: commentsRes.comments ?? [],
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  // ── Calendar ───────────────────────────────────────────────────────────────

  server.registerTool(
    'list_calendar_feeds',
    {
      title: 'List connected calendars',
      description:
        "List the caller's connected external calendars (ICS subscriptions), each with its share mode and sync status. A calendar's URL is a bearer secret and is only returned for calendars the caller owns; other household members' calendars show without a URL.",
      annotations: READ,
    },
    async () => {
      try {
        const res = await callFamilyRoute<{ feeds: any[]; timezone: string }>({
          ...ctx,
          path: '/api/v1/calendars/feeds',
          tool: 'list_calendar_feeds',
        });
        // A family-only token never sees a private calendar, even its owner's.
        const feeds = ctx.allowPrivate
          ? res.feeds
          : res.feeds.filter((feed) => feed.shareMode !== 'private');
        return jsonResult({ timezone: res.timezone, feeds, count: feeds.length });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'list_calendar_events',
    {
      title: 'List calendar events & availability',
      description:
        'The unified family calendar for a date range: visible external events (busy-only events are redacted to "Busy"), CribList tasks due in the range, and per-day availability, so an agent can answer "when is the family free?". Defaults to the current month; the range is capped at 93 days.',
      inputSchema: {
        from: z.string().optional().describe('Start date, YYYY-MM-DD (default: first of the current month)'),
        to: z.string().optional().describe('End date, YYYY-MM-DD (default: last of the current month)'),
      },
      annotations: READ,
    },
    async ({ from, to }) => {
      try {
        const query = new URLSearchParams();
        if (from) query.set('from', from);
        if (to) query.set('to', to);
        const suffix = query.toString() ? `?${query}` : '';
        const res = await callFamilyRoute<any>({
          ...ctx,
          path: `/api/v1/calendars/events${suffix}`,
          tool: 'list_calendar_events',
        });
        if (ctx.allowPrivate) return jsonResult(res);
        // Drop private calendars and recompute availability without them.
        const privateIds = new Set(
          (res.feeds as any[]).filter((f) => f.shareMode === 'private').map((f) => f.id),
        );
        const feeds = (res.feeds as any[]).filter((f) => !privateIds.has(f.id));
        const events = (res.events as any[]).filter((e) => !privateIds.has(e.feedId));
        return jsonResult({
          ...res,
          feeds,
          events,
          availability: computeAvailability(res.from, res.to, events, res.tasks),
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  // ── Writes ───────────────────────────────────────────────────────────────

  server.registerTool(
    'create_task',
    {
      title: 'Create a task',
      description:
        'Create a task in a list, a project (optionally in a column), or the Inbox. Subtasks can be created in the same call.',
      inputSchema: {
        title: z.string().min(1).describe('The task title'),
        list_id: z.number().int().positive().nullish().describe('Target list id'),
        project_id: z.number().int().positive().nullish().describe('Target project id'),
        column_id: z.number().int().positive().nullish().describe('Target Kanban column id'),
        column_title: z.string().optional().describe('Target column by title (e.g. "In Progress"); resolved within the list/project'),
        notes: z.string().nullish().describe('Free-form notes'),
        due_date: z.string().nullish().describe('Due date (YYYY-MM-DD or ISO 8601)'),
        priority: PRIORITY.optional().describe('low | normal | high | urgent'),
        starred: z.boolean().optional().describe('Star the task'),
        my_day: z.boolean().optional().describe('Add the task to My Day'),
        visibility: VISIBILITY.optional().describe('private | family (defaults to the parent list/project)'),
        labels: z.array(z.string()).optional().describe('Labels to attach'),
        custom_fields: z
          .record(CUSTOM_FIELD_VALUE)
          .optional()
          .describe('Custom field values keyed by field id, slug key (e.g. "cost"), or field name (e.g. "Cost")'),
        subtasks: z.array(z.string()).optional().describe('Subtask titles to create with the task'),
      },
      annotations: WRITE,
    },
    async (args) => {
      try {
        return await withWrite(ctx, async () => {
          const bootstrap = await fetchBootstrap(ctx);
          const listId = args.list_id ?? null;
          const projectId = args.project_id ?? null;

          const resolvedVisibility =
            args.visibility ?? parentVisibility(bootstrap, listId, projectId);
          if (!ctx.allowPrivate && resolvedVisibility === 'private') {
            throw new McpScopeError(
              'This MCP token cannot access private items. Create the task with visibility "family".',
            );
          }

          let columnId = args.column_id ?? null;
          if (columnId === null && args.column_title) {
            const columns = columnsForParent(bootstrap, listId, projectId);
            const match = findColumnByTitle(columns, args.column_title);
            if (!match) {
              throw new McpScopeError(
                `No column titled "${args.column_title}" on that list/project. Available: ${columns
                  .map((c) => c.title)
                  .join(', ') || 'none'}.`,
              );
            }
            columnId = match.id;
          }

          const customFields = args.custom_fields
            ? resolveMcpCustomFields(visibleCustomFields(bootstrap, ctx), args.custom_fields)
            : undefined;

          const created = await callFamilyRoute<{ task: RouteTask }>({
            ...ctx,
            path: '/api/v1/tasks',
            method: 'POST',
            body: {
              title: args.title,
              listId,
              projectId,
              columnId,
              notes: args.notes ?? null,
              visibility: args.visibility,
              priority: args.priority,
              starred: args.starred,
              myDayDate: args.my_day ? todayIso() : null,
              dueDate: args.due_date ?? null,
              labels: args.labels,
              customFields,
            },
            tool: 'create_task',
          });

          let task = created.task;
          for (const subtaskTitle of args.subtasks ?? []) {
            const res = await callFamilyRoute<{ task: RouteTask }>({
              ...ctx,
              path: `/api/v1/tasks/${task.id}/subtasks`,
              method: 'POST',
              body: { title: subtaskTitle },
              tool: 'create_task',
            });
            task = res.task;
          }
          return jsonResult({ task });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'update_task',
    {
      title: 'Update a task',
      description:
        'Update a task’s fields, including moving it between columns by id or title. Set labels to replace them, or use add_labels / remove_labels to tag it without clobbering existing labels (both case-insensitive).',
      inputSchema: {
        task_id: z.number().int().positive().describe('The task id'),
        title: z.string().min(1).optional(),
        notes: z.string().nullish(),
        completed: z.boolean().optional(),
        starred: z.boolean().optional(),
        my_day: z.boolean().optional().describe('true adds it to My Day, false removes it'),
        due_date: z.string().nullish(),
        priority: PRIORITY.optional(),
        column_id: z.number().int().positive().nullish(),
        column_title: z.string().optional().describe('Move to a column by title within the task’s board'),
        list_id: z.number().int().positive().nullish(),
        project_id: z.number().int().positive().nullish(),
        labels: z.array(z.string()).optional().describe('Replace every label on the task'),
        add_labels: z.array(z.string()).optional().describe('Add labels, skipping any that already exist (case-insensitive)'),
        remove_labels: z.array(z.string()).optional().describe('Remove labels by name (case-insensitive)'),
        custom_fields: z
          .record(CUSTOM_FIELD_VALUE)
          .optional()
          .describe('Merge custom field values keyed by field id, key, or name (pass null to clear a field)'),
        visibility: VISIBILITY.optional(),
      },
      annotations: UPDATE,
    },
    async (args) => {
      try {
        return await withWrite(ctx, async () => {
          const bootstrap = await fetchBootstrap(ctx);
          const task = bootstrap.tasks.find((t) => t.id === args.task_id);
          if (!task || (!ctx.allowPrivate && task.visibility === 'private')) {
            throw new McpScopeError(`Task ${args.task_id} was not found.`);
          }
          if (!ctx.allowPrivate && args.visibility === 'private') {
            throw new McpScopeError('This MCP token cannot move items into private visibility.');
          }

          let columnId = args.column_id;
          if (columnId === undefined && args.column_title) {
            const columns = columnsForTask(bootstrap, task);
            const match = findColumnByTitle(columns, args.column_title);
            if (!match) {
              throw new McpScopeError(
                `No column titled "${args.column_title}" on this task’s board. Available: ${columns
                  .map((c) => c.title)
                  .join(', ') || 'none'}.`,
              );
            }
            columnId = match.id;
          }

          const body: Record<string, unknown> = {};
          if (args.title !== undefined) body.title = args.title;
          if (args.notes !== undefined) body.notes = args.notes;
          if (args.completed !== undefined) body.completed = args.completed;
          if (args.starred !== undefined) body.starred = args.starred;
          if (args.my_day !== undefined) body.myDayDate = args.my_day ? todayIso() : null;
          if (args.due_date !== undefined) body.dueDate = args.due_date;
          if (args.priority !== undefined) body.priority = args.priority;
          if (columnId !== undefined) body.columnId = columnId;
          if (args.list_id !== undefined) body.listId = args.list_id;
          if (args.project_id !== undefined) body.projectId = args.project_id;
          if (args.labels !== undefined) body.labels = args.labels;
          else if (args.add_labels !== undefined || args.remove_labels !== undefined) {
            body.labels = mergeLabels(task.labels ?? [], args.add_labels ?? [], args.remove_labels ?? []);
          }
          if (args.custom_fields !== undefined) {
            body.customFields = resolveMcpCustomFields(visibleCustomFields(bootstrap, ctx), args.custom_fields);
          }
          if (args.visibility !== undefined) body.visibility = args.visibility;

          const updated = await callFamilyRoute<{ task: RouteTask }>({
            ...ctx,
            path: `/api/v1/tasks/${args.task_id}`,
            method: 'PATCH',
            body,
            tool: 'update_task',
          });
          return jsonResult({ task: updated.task });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'move_task_column',
    {
      title: 'Move a task to a Kanban column',
      description:
        'Move a task card to a column by id or title (e.g. "In Progress", "Purchased"). Moving to a completion column marks the task complete; moving out reopens it; a rejected column never completes it. Pass comment to leave a note with a "From → To" transition in one call.',
      inputSchema: {
        task_id: z.number().int().positive().describe('The task id'),
        column_id: z.number().int().positive().optional().describe('Destination column id'),
        column_title: z.string().optional().describe('Destination column title (used when column_id is absent)'),
        comment: z.string().max(4000).optional().describe('Optional note to attach, recorded with the transition'),
      },
      annotations: UPDATE,
    },
    async ({ task_id, column_id, column_title, comment }) => {
      try {
        return await withWrite(ctx, async () => {
          if (column_id === undefined && !column_title) {
            throw new McpScopeError('Provide either column_id or column_title.');
          }
          const bootstrap = await fetchBootstrap(ctx);
          const task = bootstrap.tasks.find((t) => t.id === task_id);
          if (!task || (!ctx.allowPrivate && task.visibility === 'private')) {
            throw new McpScopeError(`Task ${task_id} was not found.`);
          }

          let destination = column_id;
          if (destination === undefined && column_title) {
            const columns = columnsForTask(bootstrap, task);
            const match = findColumnByTitle(columns, column_title);
            if (!match) {
              throw new McpScopeError(
                `No column titled "${column_title}" on this task’s board. Available: ${columns
                  .map((c) => c.title)
                  .join(', ') || 'none'}.`,
              );
            }
            destination = match.id;
          }

          const columns = columnsForTask(bootstrap, task);
          const fromColumn = columns.find((c) => c.id === task.columnId) ?? null;
          const toColumn = columns.find((c) => c.id === destination) ?? null;

          const updated = await callFamilyRoute<{ task: RouteTask }>({
            ...ctx,
            path: `/api/v1/tasks/${task_id}`,
            method: 'PATCH',
            body: { columnId: destination },
            tool: 'move_task_column',
          });

          let postedComment: Record<string, unknown> | null = null;
          if (comment && comment.trim()) {
            const transition = `${fromColumn?.title ?? 'Unknown'} → ${toColumn?.title ?? 'Unknown'}`;
            const res = await callFamilyRoute<{ comment: Record<string, unknown> }>({
              ...ctx,
              path: `/api/v1/tasks/${task_id}/comments`,
              method: 'POST',
              body: { body: comment.trim(), transition, authorKind: 'agent' },
              tool: 'move_task_column',
            });
            postedComment = res.comment;
          }
          return jsonResult({ task: updated.task, comment: postedComment });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'manage_subtasks',
    {
      title: 'Manage subtasks',
      description: 'Add, complete/uncomplete, or delete a subtask on a task.',
      inputSchema: {
        task_id: z.number().int().positive().describe('The parent task id'),
        action: z.enum(['add', 'update', 'delete']).describe('What to do'),
        subtask_id: z.number().int().positive().optional().describe('Required for update/delete'),
        title: z.string().optional().describe('Required for add; new title for update'),
        completed: z.boolean().optional().describe('For update: mark the subtask done or not done'),
      },
      annotations: WRITE,
    },
    async ({ task_id, action, subtask_id, title, completed }) => {
      try {
        return await withWrite(ctx, async () => {
          const bootstrap = await fetchBootstrap(ctx);
          const task = bootstrap.tasks.find((t) => t.id === task_id);
          if (!task || (!ctx.allowPrivate && task.visibility === 'private')) {
            throw new McpScopeError(`Task ${task_id} was not found.`);
          }

          if (action === 'add') {
            if (!title) throw new McpScopeError('A title is required to add a subtask.');
            const res = await callFamilyRoute<{ subtask: unknown; task: RouteTask }>({
              ...ctx,
              path: `/api/v1/tasks/${task_id}/subtasks`,
              method: 'POST',
              body: { title },
              tool: 'manage_subtasks',
            });
            return jsonResult({ subtask: res.subtask, task: res.task });
          }

          if (subtask_id === undefined) {
            throw new McpScopeError(`subtask_id is required to ${action} a subtask.`);
          }
          if (!task.subtasks.some((s) => s.id === subtask_id)) {
            throw new McpScopeError(`Subtask ${subtask_id} does not belong to task ${task_id}.`);
          }

          if (action === 'update') {
            const body: Record<string, unknown> = {};
            if (title !== undefined) body.title = title;
            if (completed !== undefined) body.completed = completed;
            const res = await callFamilyRoute<{ subtask: unknown; task: RouteTask }>({
              ...ctx,
              path: `/api/v1/subtasks/${subtask_id}`,
              method: 'PATCH',
              body,
              tool: 'manage_subtasks',
            });
            return jsonResult({ subtask: res.subtask, task: res.task });
          }

          await callFamilyRoute({
            ...ctx,
            path: `/api/v1/subtasks/${subtask_id}`,
            method: 'DELETE',
            tool: 'manage_subtasks',
          });
          return jsonResult({ deleted: subtask_id, task_id });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'create_container',
    {
      title: 'Create a list or project',
      description: 'Create a new list or project, with optional custom Kanban columns.',
      inputSchema: {
        kind: KIND.describe('list or project'),
        title: z.string().min(1).describe('Container title'),
        description: z.string().nullish().describe('Project description (ignored for lists)'),
        icon: z.string().nullish().describe('Icon name'),
        visibility: VISIBILITY.optional().describe('private | family (default family)'),
        default_view: VIEW.optional().describe('list | board'),
        sort_mode: SORT_MODE.optional().describe('manual | label | due | priority | alpha (default manual)'),
        custom_field_ids: z
          .array(z.number().int().positive())
          .optional()
          .describe('IDs of custom fields to attach to this container (see list_custom_fields; default [])'),
        project_id: z.number().int().positive().nullish().describe('For lists: the project to place it in'),
        columns: z.array(z.string()).optional().describe('Custom column titles, in order'),
      },
      annotations: WRITE,
    },
    async (args) => {
      try {
        return await withWrite(ctx, async () => {
          const visibility = args.visibility ?? 'family';
          if (!ctx.allowPrivate && visibility === 'private') {
            throw new McpScopeError('This MCP token cannot create private items.');
          }
          if (args.custom_field_ids && args.custom_field_ids.length > 0 && !ctx.allowPrivate) {
            const bootstrap = await fetchBootstrap(ctx);
            const allowed = new Set(visibleCustomFields(bootstrap, ctx).map((f) => f.id));
            for (const id of args.custom_field_ids) {
              if (!allowed.has(id)) throw new McpScopeError(`Custom field ${id} was not found.`);
            }
          }
          const columns = (args.columns ?? []).map((title) => ({ title }));

          if (args.kind === 'project') {
            const res = await callFamilyRoute<{ project: RouteContainer }>({
              ...ctx,
              path: '/api/v1/projects',
              method: 'POST',
              body: {
                title: args.title,
                description: args.description ?? null,
                icon: args.icon ?? null,
                visibility,
                defaultView: args.default_view,
                sortMode: args.sort_mode,
                customFieldIds: args.custom_field_ids,
                columns: columns.length ? columns : undefined,
              },
              tool: 'create_container',
            });
            return jsonResult({ kind: 'project', container: res.project });
          }

          const res = await callFamilyRoute<{ list: RouteContainer }>({
            ...ctx,
            path: '/api/v1/lists',
            method: 'POST',
            body: {
              title: args.title,
              projectId: args.project_id ?? null,
              icon: args.icon ?? null,
              visibility,
              defaultView: args.default_view,
              sortMode: args.sort_mode,
              customFieldIds: args.custom_field_ids,
              columns: columns.length ? columns : undefined,
            },
            tool: 'create_container',
          });
          return jsonResult({ kind: 'list', container: res.list });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'update_container',
    {
      title: 'Update a list or project',
      description:
        'Update a visible list or project — its title, visibility, default_view, persisted sort_mode, and/or custom_field_ids (attach custom fields defined in Settings to this container).',
      inputSchema: {
        kind: KIND.describe('list or project'),
        container_id: z.number().int().positive().describe('The container id'),
        title: z.string().min(1).optional(),
        visibility: VISIBILITY.optional().describe('private | family'),
        default_view: VIEW.optional().describe('list | board'),
        sort_mode: SORT_MODE.optional().describe('manual | label | due | priority | alpha'),
        custom_field_ids: z
          .array(z.number().int().positive())
          .optional()
          .describe('Replace the list of custom field IDs attached to this container'),
      },
      annotations: UPDATE,
    },
    async ({ kind, container_id, title, visibility, default_view, sort_mode, custom_field_ids }) => {
      try {
        return await withWrite(ctx, async () => {
          const bootstrap = await fetchBootstrap(ctx);
          const container = allContainers(bootstrap).find(
            ({ kind: k, container: c }) => k === kind && c.id === container_id,
          )?.container;
          if (!container || (!ctx.allowPrivate && container.visibility === 'private')) {
            throw new McpScopeError(`Container ${container_id} was not found.`);
          }
          if (!ctx.allowPrivate && visibility === 'private') {
            throw new McpScopeError('This MCP token cannot move items into private visibility.');
          }
          if (custom_field_ids !== undefined && !ctx.allowPrivate) {
            const allowed = new Set(visibleCustomFields(bootstrap, ctx).map((f) => f.id));
            for (const id of custom_field_ids) {
              if (!allowed.has(id)) throw new McpScopeError(`Custom field ${id} was not found.`);
            }
          }

          const body: Record<string, unknown> = {};
          if (title !== undefined) body.title = title;
          if (visibility !== undefined) body.visibility = visibility;
          if (default_view !== undefined) body.defaultView = default_view;
          if (sort_mode !== undefined) body.sortMode = sort_mode;
          if (custom_field_ids !== undefined) body.customFieldIds = custom_field_ids;

          const path = kind === 'project' ? `/api/v1/projects/${container_id}` : `/api/v1/lists/${container_id}`;
          const updated = await callFamilyRoute<{ project?: RouteContainer; list?: RouteContainer }>({
            ...ctx,
            path,
            method: 'PATCH',
            body,
            tool: 'update_container',
          });
          return jsonResult({ kind, container: updated.project ?? updated.list });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'bulk_update_task_labels',
    {
      title: 'Bulk-update task labels',
      description:
        'Apply label changes across several tasks in one call, validating visibility for each: replace with labels, or tag with add_labels / remove_labels (both case-insensitive), and optionally set shared notes (e.g. flyer or price info).',
      inputSchema: {
        task_ids: z.array(z.number().int().positive()).min(1).describe('The tasks to update'),
        labels: z.array(z.string()).optional().describe('Replace every task’s labels with this set'),
        add_labels: z.array(z.string()).optional().describe('Labels to add to every task, skipping duplicates (case-insensitive)'),
        remove_labels: z.array(z.string()).optional().describe('Labels to remove from every task (case-insensitive)'),
        notes: z.string().nullish().describe('Optional notes applied to every task (e.g. flyer/price info)'),
      },
      annotations: WRITE,
    },
    async ({ task_ids, labels, add_labels, remove_labels, notes }) => {
      try {
        return await withWrite(ctx, async () => {
          const bootstrap = await fetchBootstrap(ctx);
          const byId = new Map(bootstrap.tasks.map((t) => [t.id, t]));

          const updated: RouteTask[] = [];
          for (const taskId of task_ids) {
            const task = byId.get(taskId);
            if (!task || (!ctx.allowPrivate && task.visibility === 'private')) {
              throw new McpScopeError(`Task ${taskId} was not found.`);
            }
            const body: Record<string, unknown> = {};
            if (labels !== undefined) body.labels = labels;
            else if (add_labels !== undefined || remove_labels !== undefined) {
              body.labels = mergeLabels(task.labels ?? [], add_labels ?? [], remove_labels ?? []);
            }
            if (notes !== undefined) body.notes = notes;
            if (Object.keys(body).length === 0) {
              updated.push(task);
              continue;
            }
            const res = await callFamilyRoute<{ task: RouteTask }>({
              ...ctx,
              path: `/api/v1/tasks/${taskId}`,
              method: 'PATCH',
              body,
              tool: 'bulk_update_task_labels',
            });
            updated.push(res.task);
          }
          return jsonResult({ tasks: updated, count: updated.length });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  // ── Task feedback & column management ──────────────────────────────────────

  server.registerTool(
    'list_task_comments',
    {
      title: 'List a task’s comments',
      description: 'The full chronological feedback/decision thread for one visible task.',
      inputSchema: {
        task_id: z.number().int().positive().describe('The task id'),
      },
      annotations: READ,
    },
    async ({ task_id }) => {
      try {
        const bootstrap = await fetchBootstrap(ctx);
        const task = bootstrap.tasks.find((t) => t.id === task_id);
        if (!task || (!ctx.allowPrivate && task.visibility === 'private')) {
          throw new McpScopeError(`Task ${task_id} was not found.`);
        }
        const res = await callFamilyRoute<{ comments: Array<Record<string, unknown>> }>({
          ...ctx,
          path: `/api/v1/tasks/${task_id}/comments`,
          tool: 'list_task_comments',
        });
        const comments = res.comments ?? [];
        return jsonResult({ task_id, comments, count: comments.length });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'add_task_comment',
    {
      title: 'Add a task comment',
      description:
        'Append a note to a task’s feedback thread — a rejection reason, an acceptance rationale, or a research update. Defaults author_kind to "agent". Optionally record a transition such as "Proposed → Rejected".',
      inputSchema: {
        task_id: z.number().int().positive().describe('The task id'),
        body: z.string().min(1).max(4000).describe('The comment text'),
        transition: z.string().max(200).nullish().describe('Optional transition label, e.g. "Proposed → Rejected"'),
        author_kind: z.enum(['user', 'agent']).optional().describe('user | agent (default agent)'),
      },
      annotations: WRITE,
    },
    async ({ task_id, body, transition, author_kind }) => {
      try {
        return await withWrite(ctx, async () => {
          const bootstrap = await fetchBootstrap(ctx);
          const task = bootstrap.tasks.find((t) => t.id === task_id);
          if (!task || (!ctx.allowPrivate && task.visibility === 'private')) {
            throw new McpScopeError(`Task ${task_id} was not found.`);
          }
          const res = await callFamilyRoute<{ comment: Record<string, unknown> }>({
            ...ctx,
            path: `/api/v1/tasks/${task_id}/comments`,
            method: 'POST',
            body: { body, transition: transition ?? null, authorKind: author_kind ?? 'agent' },
            tool: 'add_task_comment',
          });
          return jsonResult({ comment: res.comment });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'manage_columns',
    {
      title: 'Manage Kanban columns',
      description:
        'Add, update (title, role, wip_limit, position) or delete a column on a visible list or project. Roles: default | done (completes a card, e.g. Purchased) | rejected (never completes, e.g. Rejected).',
      inputSchema: {
        kind: KIND.describe('list or project'),
        container_id: z.number().int().positive().describe('The container id'),
        action: z.enum(['add', 'update', 'delete']).describe('What to do'),
        column_id: z.number().int().positive().optional().describe('Required for update/delete'),
        title: z.string().min(1).optional().describe('Required for add; new title for update'),
        role: z.enum(['default', 'done', 'rejected']).optional().describe('Semantic lane role'),
        wip_limit: z.number().int().nullish().describe('Work-in-progress limit'),
        position: z.number().int().optional().describe('Ordering position'),
      },
      annotations: WRITE,
    },
    async ({ kind, container_id, action, column_id, title, role, wip_limit, position }) => {
      try {
        return await withWrite(ctx, async () => {
          const bootstrap = await fetchBootstrap(ctx);
          const container = allContainers(bootstrap).find(
            ({ kind: k, container: c }) => k === kind && c.id === container_id,
          )?.container;
          if (!container || (!ctx.allowPrivate && container.visibility === 'private')) {
            throw new McpScopeError(`Container ${container_id} was not found.`);
          }

          if (action === 'add') {
            if (!title) throw new McpScopeError('A title is required to add a column.');
            const res = await callFamilyRoute<{ column: RouteColumn }>({
              ...ctx,
              path: '/api/v1/columns',
              method: 'POST',
              body: {
                listId: kind === 'list' ? container_id : null,
                projectId: kind === 'project' ? container_id : null,
                title,
                role,
                wipLimit: wip_limit ?? null,
                position,
              },
              tool: 'manage_columns',
            });
            return jsonResult({ column: res.column });
          }

          if (column_id === undefined) {
            throw new McpScopeError(`column_id is required to ${action} a column.`);
          }
          if (!(container.columns ?? []).some((c) => c.id === column_id)) {
            throw new McpScopeError(`Column ${column_id} does not belong to container ${container_id}.`);
          }

          if (action === 'update') {
            const body: Record<string, unknown> = {};
            if (title !== undefined) body.title = title;
            if (role !== undefined) body.role = role;
            if (wip_limit !== undefined) body.wipLimit = wip_limit;
            if (position !== undefined) body.position = position;
            const res = await callFamilyRoute<{ column: RouteColumn }>({
              ...ctx,
              path: `/api/v1/columns/${column_id}`,
              method: 'PATCH',
              body,
              tool: 'manage_columns',
            });
            return jsonResult({ column: res.column });
          }

          await callFamilyRoute({
            ...ctx,
            path: `/api/v1/columns/${column_id}`,
            method: 'DELETE',
            tool: 'manage_columns',
          });
          return jsonResult({ deleted: column_id, container_id });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  // ── Custom fields ──────────────────────────────────────────────────────────

  server.registerTool(
    'list_custom_fields',
    {
      title: 'List custom fields',
      description:
        'List all visible user-defined custom task fields (created in Settings or via MCP), including id, key, name, fieldType (text|number|currency|url|date|checkbox), and visibility.',
      annotations: READ,
    },
    async () => {
      try {
        const bootstrap = await fetchBootstrap(ctx);
        const customFields = visibleCustomFields(bootstrap, ctx);
        return jsonResult({ customFields, count: customFields.length });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'create_custom_field',
    {
      title: 'Create a custom field',
      description:
        'Create a custom task field (e.g. Cost [currency], Store [text], Product Link [url], Wrapped [checkbox]) that can then be attached to any project or list via update_container/create_container.',
      inputSchema: {
        name: z.string().min(1).max(60).describe('Display name, e.g. "Cost", "Store", "Size"'),
        field_type: CUSTOM_FIELD_TYPE.optional().describe('text | number | currency | url | date | checkbox (default text)'),
        visibility: VISIBILITY.optional().describe('private | family (default family)'),
      },
      annotations: WRITE,
    },
    async ({ name, field_type, visibility }) => {
      try {
        return await withWrite(ctx, async () => {
          const vis = visibility ?? 'family';
          if (!ctx.allowPrivate && vis === 'private') {
            throw new McpScopeError('This MCP token cannot create private custom fields.');
          }
          const res = await callFamilyRoute<{ customField: RouteCustomField }>({
            ...ctx,
            path: '/api/v1/custom-fields',
            method: 'POST',
            body: { name, fieldType: field_type ?? 'text', visibility: vis },
            tool: 'create_custom_field',
          });
          return jsonResult({ customField: res.customField });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'update_custom_field',
    {
      title: 'Update a custom field',
      description: 'Rename, change type, or change visibility of a visible custom field.',
      inputSchema: {
        field_id: z.number().int().positive().describe('The custom field id'),
        name: z.string().min(1).max(60).optional(),
        field_type: CUSTOM_FIELD_TYPE.optional(),
        visibility: VISIBILITY.optional(),
      },
      annotations: UPDATE,
    },
    async ({ field_id, name, field_type, visibility }) => {
      try {
        return await withWrite(ctx, async () => {
          const bootstrap = await fetchBootstrap(ctx);
          const existing = visibleCustomFields(bootstrap, ctx).find((f) => f.id === field_id);
          if (!existing) throw new McpScopeError(`Custom field ${field_id} was not found.`);
          if (!ctx.allowPrivate && visibility === 'private') {
            throw new McpScopeError('This MCP token cannot make items private.');
          }
          const body: Record<string, unknown> = {};
          if (name !== undefined) body.name = name;
          if (field_type !== undefined) body.fieldType = field_type;
          if (visibility !== undefined) body.visibility = visibility;
          const res = await callFamilyRoute<{ customField: RouteCustomField }>({
            ...ctx,
            path: `/api/v1/custom-fields/${field_id}`,
            method: 'PATCH',
            body,
            tool: 'update_custom_field',
          });
          return jsonResult({ customField: res.customField });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'delete_custom_field',
    {
      title: 'Delete a custom field',
      description: 'Delete a custom field and detach it from all containers and tasks.',
      inputSchema: {
        field_id: z.number().int().positive().describe('The custom field id'),
      },
      annotations: WRITE,
    },
    async ({ field_id }) => {
      try {
        return await withWrite(ctx, async () => {
          const bootstrap = await fetchBootstrap(ctx);
          const existing = visibleCustomFields(bootstrap, ctx).find((f) => f.id === field_id);
          if (!existing) throw new McpScopeError(`Custom field ${field_id} was not found.`);
          await callFamilyRoute({
            ...ctx,
            path: `/api/v1/custom-fields/${field_id}`,
            method: 'DELETE',
            tool: 'delete_custom_field',
          });
          return jsonResult({ deleted: field_id });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'summarize_container',
    {
      title: 'Summarize a container’s numeric/currency fields & feedback',
      description:
        'Deterministic rollups for a visible list or project computed from an attached currency/number custom field (auto-picks the first currency field attached to the container, or pass sum_field by key/name/id): per-column counts and totals, per-facet (default "for:") breakdowns, tasks missing the field or facet, and the most recent feedback notes.',
      inputSchema: {
        kind: KIND.describe('list or project'),
        container_id: z.number().int().positive().describe('The container id'),
        facet_key: z.string().optional().describe('The label facet to break down by (default "for")'),
        sum_field: z
          .string()
          .optional()
          .describe('Optional custom field id, key, or name to sum (defaults to the container’s first currency custom field)'),
      },
      annotations: READ,
    },
    async ({ kind, container_id, facet_key, sum_field }) => {
      try {
        const bootstrap = await fetchBootstrap(ctx);
        const container = allContainers(bootstrap).find(
          ({ kind: k, container: c }) => k === kind && c.id === container_id,
        )?.container;
        if (!container || (!ctx.allowPrivate && container.visibility === 'private')) {
          throw new McpScopeError(`Container ${container_id} was not found.`);
        }

        const fields = visibleCustomFields(bootstrap, ctx);
        const fieldById = new Map(fields.map((f) => [f.id, f]));
        const attached = (container.customFieldIds ?? [])
          .map((id) => fieldById.get(id))
          .filter((f): f is RouteCustomField => Boolean(f));

        let targetField: RouteCustomField | null = null;
        if (sum_field) {
          const q = sum_field.trim().toLowerCase();
          targetField =
            fields.find(
              (f) => String(f.id) === sum_field || f.key.toLowerCase() === q || f.name.trim().toLowerCase() === q,
            ) ?? null;
          if (!targetField) {
            throw new McpScopeError(`Custom field "${sum_field}" was not found.`);
          }
        } else {
          targetField =
            attached.find((f) => f.fieldType === 'currency') ??
            attached.find((f) => f.fieldType === 'number') ??
            null;
        }

        const facetKey = (facet_key ?? 'for').replace(/:$/, '').trim().toLowerCase();
        const tasks = bootstrap.tasks.filter(
          (t) =>
            (kind === 'project' ? t.projectId === container_id : t.listId === container_id) &&
            (ctx.allowPrivate || t.visibility === 'family'),
        );
        const columns = columnsForParent(
          bootstrap,
          kind === 'list' ? container_id : null,
          kind === 'project' ? container_id : null,
        );
        const columnTitle = (id: number | null): string =>
          (id !== null ? columns.find((c) => c.id === id)?.title : undefined) ?? 'Unassigned';

        interface Bucket {
          count: number;
          valued_count: number;
          total_cents: number;
        }
        const bump = (map: Map<string, Bucket>, key: string): Bucket => {
          let bucket = map.get(key);
          if (!bucket) {
            bucket = { count: 0, valued_count: 0, total_cents: 0 };
            map.set(key, bucket);
          }
          return bucket;
        };
        const serializeBucket = (b: Bucket) => ({
          count: b.count,
          priced_count: b.valued_count,
          total: b.total_cents / 100,
        });
        const numericCentsOf = (t: RouteTask): number | null => {
          if (!targetField) return null;
          const raw = (t.customFields ?? {})[String(targetField.id)];
          return typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw * 100) : null;
        };
        const facetValueOf = (t: RouteTask): string | null => {
          const match = (t.labels ?? []).find((l) => l.toLowerCase().startsWith(`${facetKey}:`));
          if (!match) return null;
          const value = match.slice(match.indexOf(':') + 1).trim();
          return value || null;
        };

        const byColumn = new Map<string, Bucket>();
        const byFacet = new Map<string, Map<string, Bucket>>();
        const missingFieldTaskIds: number[] = [];
        const missingFacetTaskIds: number[] = [];

        for (const t of tasks) {
          const column = columnTitle(t.columnId);
          const columnBucket = bump(byColumn, column);
          columnBucket.count += 1;
          const cents = numericCentsOf(t);
          if (targetField) {
            if (cents === null) {
              missingFieldTaskIds.push(t.id);
            } else {
              columnBucket.valued_count += 1;
              columnBucket.total_cents += cents;
            }
          }

          const facetValue = facetValueOf(t);
          if (facetValue === null) {
            missingFacetTaskIds.push(t.id);
          } else {
            let perColumn = byFacet.get(facetValue);
            if (!perColumn) {
              perColumn = new Map<string, Bucket>();
              byFacet.set(facetValue, perColumn);
            }
            const facetBucket = bump(perColumn, column);
            facetBucket.count += 1;
            if (cents !== null) {
              facetBucket.valued_count += 1;
              facetBucket.total_cents += cents;
            }
          }
        }

        const commentsByTask = await fetchCommentsForTasks(ctx, tasks.map((t) => t.id));
        const recentFeedback = tasks
          .flatMap((t) =>
            (commentsByTask.get(t.id) ?? []).map((c) => ({
              task_id: t.id,
              task_title: t.title,
              column: columnTitle(t.columnId),
              author_kind: c.authorKind ?? 'user',
              author_name: c.authorName ?? null,
              transition: c.transition ?? null,
              body: c.body,
              created_at: c.createdAt ?? null,
            })),
          )
          .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
          .slice(0, 20);

        return jsonResult({
          kind,
          container_id,
          facet_key: facetKey,
          sumField: targetField
            ? { id: targetField.id, key: targetField.key, name: targetField.name, fieldType: targetField.fieldType }
            : null,
          task_count: tasks.length,
          byColumn: Object.fromEntries([...byColumn].map(([col, b]) => [col, serializeBucket(b)])),
          byFacet: Object.fromEntries(
            [...byFacet].map(([value, cols]) => [
              value,
              Object.fromEntries([...cols].map(([col, b]) => [col, serializeBucket(b)])),
            ]),
          ),
          missingFieldTaskIds,
          missingFacetTaskIds,
          recentFeedback,
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  // ── Templates ──────────────────────────────────────────────────────────────

  server.registerTool(
    'list_templates',
    {
      title: 'List templates',
      description:
        'List the built-in template gallery plus the caller’s visible custom templates. Filter by category and/or kind (list/project).',
      inputSchema: {
        category: z.string().optional().describe('Only templates in this category'),
        kind: KIND.optional().describe('Only list or project templates'),
      },
      annotations: READ,
    },
    async ({ category, kind }) => {
      try {
        const query = new URLSearchParams();
        if (category) query.set('category', category);
        if (kind) query.set('kind', kind);
        const suffix = query.toString() ? `?${query}` : '';
        const res = await callFamilyRoute<{ builtIn: unknown[]; custom: any[]; categories: string[] }>({
          ...ctx,
          path: `/api/v1/templates${suffix}`,
          tool: 'list_templates',
        });
        // A family-only token never sees its owner's private custom templates.
        const custom = ctx.allowPrivate
          ? res.custom
          : res.custom.filter((t) => t.visibility === 'family');
        return jsonResult({
          builtIn: res.builtIn,
          custom,
          categories: res.categories,
          count: res.builtIn.length + custom.length,
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'get_template',
    {
      title: 'Get a template',
      description:
        'Full detail for one template — its metadata and complete blueprint of columns, tasks and subtasks. Accepts a built-in id (builtin:<slug>) or a numeric custom id.',
      inputSchema: {
        template_id: z.string().min(1).describe('Built-in id (builtin:<slug>) or numeric custom template id'),
      },
      annotations: READ,
    },
    async ({ template_id }) => {
      try {
        const res = await callFamilyRoute<{ template: any }>({
          ...ctx,
          path: `/api/v1/templates/${encodeURIComponent(template_id)}`,
          tool: 'get_template',
        });
        if (!ctx.allowPrivate && !res.template.isBuiltIn && res.template.visibility === 'private') {
          throw new McpScopeError(`Template ${template_id} was not found.`);
        }
        return jsonResult({ template: res.template });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'instantiate_template',
    {
      title: 'Create a list or project from a template',
      description:
        'Stamp out a live list or project from a built-in or custom template. Optionally name it, choose visibility, and pass an anchor date so relative due offsets become real due dates.',
      inputSchema: {
        template_id: z.string().min(1).describe('Built-in id (builtin:<slug>) or numeric custom template id'),
        title: z.string().min(1).optional().describe('Name for the new list/project (defaults to the template title)'),
        visibility: VISIBILITY.optional().describe('private | family (defaults to the template’s visibility)'),
        anchor_date: z.string().optional().describe('YYYY-MM-DD start date used to resolve dueOffsetDays'),
      },
      annotations: WRITE,
    },
    async ({ template_id, title, visibility, anchor_date }) => {
      try {
        return await withWrite(ctx, async () => {
          if (!ctx.allowPrivate) {
            const peek = await callFamilyRoute<{ template: any }>({
              ...ctx,
              path: `/api/v1/templates/${encodeURIComponent(template_id)}`,
              tool: 'instantiate_template',
            });
            if (!peek.template.isBuiltIn && peek.template.visibility === 'private') {
              throw new McpScopeError(`Template ${template_id} was not found.`);
            }
            if (visibility === 'private') {
              throw new McpScopeError('This MCP token cannot create private items.');
            }
          }
          const body: Record<string, unknown> = { anchorDate: anchor_date ?? null };
          if (title !== undefined) body.title = title;
          if (visibility !== undefined) body.visibility = visibility;
          const result = await callFamilyRoute({
            ...ctx,
            path: `/api/v1/templates/${encodeURIComponent(template_id)}/instantiate`,
            method: 'POST',
            body,
            tool: 'instantiate_template',
          });
          return jsonResult(result);
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'save_container_as_template',
    {
      title: 'Save a list or project as a template',
      description:
        'Snapshot a visible list or project into a new editable custom template — columns, tasks, subtasks, notes, labels and priorities, with all completion state stripped.',
      inputSchema: {
        container_kind: KIND.describe('list or project'),
        container_id: z.number().int().positive().describe('The container to snapshot'),
        title: z.string().min(1).optional().describe('Template name (defaults to the container title)'),
        description: z.string().nullish().describe('Template description'),
        category: z.string().nullish().describe('Template category'),
        visibility: VISIBILITY.optional().describe('private | family (defaults to the container’s visibility)'),
        include_completed: z.boolean().optional().describe('Include completed tasks (default true)'),
        link_container: z.boolean().optional().describe('Link the container back to the new template (default true)'),
      },
      annotations: WRITE,
    },
    async (args) => {
      try {
        return await withWrite(ctx, async () => {
          if (!ctx.allowPrivate && args.visibility === 'private') {
            throw new McpScopeError('This MCP token cannot create private templates.');
          }
          const res = await callFamilyRoute<{ template: any }>({
            ...ctx,
            path: '/api/v1/templates/from-container',
            method: 'POST',
            body: {
              containerKind: args.container_kind,
              containerId: args.container_id,
              title: args.title,
              description: args.description ?? null,
              category: args.category ?? null,
              visibility: args.visibility,
              includeCompleted: args.include_completed,
              linkContainer: args.link_container,
            },
            tool: 'save_container_as_template',
          });
          return jsonResult({ template: res.template });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'create_template',
    {
      title: 'Create a template',
      description:
        'Create a custom template from scratch, or fork a built-in (source_builtin_id) or another visible custom template (source_template_id). Explicit fields override the seed.',
      inputSchema: {
        kind: KIND.optional().describe('list or project (default list)'),
        title: z.string().min(1).optional().describe('Template name'),
        description: z.string().nullish().describe('Template description'),
        category: z.string().nullish().describe('Template category'),
        icon: z.string().nullish().describe('Icon slug from the curated set'),
        color: z.string().nullish().describe('Semantic color token (primary/accent/ok/danger/ink) or null'),
        visibility: VISIBILITY.optional().describe('private | family (default family)'),
        default_view: VIEW.optional().describe('list | board'),
        sort_mode: SORT_MODE.optional().describe('manual | label | due | priority | alpha'),
        source_builtin_id: z.string().optional().describe('Fork this built-in gallery template'),
        source_template_id: z.number().int().positive().optional().describe('Clone this visible custom template'),
        blueprint: templateBlueprintSchema.optional().describe('The template’s columns and tasks'),
      },
      annotations: WRITE,
    },
    async (args) => {
      try {
        return await withWrite(ctx, async () => {
          if (!ctx.allowPrivate && args.visibility === 'private') {
            throw new McpScopeError('This MCP token cannot create private templates.');
          }
          const body: Record<string, unknown> = {};
          if (args.kind !== undefined) body.kind = args.kind;
          if (args.title !== undefined) body.title = args.title;
          if (args.description !== undefined) body.description = args.description;
          if (args.category !== undefined) body.category = args.category;
          if (args.icon !== undefined) body.icon = args.icon;
          if (args.color !== undefined) body.color = args.color;
          if (args.visibility !== undefined) body.visibility = args.visibility;
          if (args.default_view !== undefined) body.defaultView = args.default_view;
          if (args.sort_mode !== undefined) body.sortMode = args.sort_mode;
          if (args.source_builtin_id !== undefined) body.sourceBuiltinId = args.source_builtin_id;
          if (args.source_template_id !== undefined) body.sourceTemplateId = args.source_template_id;
          if (args.blueprint !== undefined) body.blueprint = args.blueprint;
          const res = await callFamilyRoute<{ template: any }>({
            ...ctx,
            path: '/api/v1/templates',
            method: 'POST',
            body,
            tool: 'create_template',
          });
          return jsonResult({ template: res.template });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'update_template',
    {
      title: 'Update a template',
      description:
        'Update a custom template’s metadata and/or blueprint, or refresh it from a container with sync_from_container (set dry_run to preview the diff without writing). Built-ins are read-only.',
      inputSchema: {
        template_id: z.string().min(1).describe('Numeric custom template id'),
        title: z.string().min(1).optional(),
        description: z.string().nullish(),
        category: z.string().nullish(),
        icon: z.string().nullish(),
        color: z.string().nullish(),
        visibility: VISIBILITY.optional().describe('private | family (owner only)'),
        default_view: VIEW.optional(),
        sort_mode: SORT_MODE.optional(),
        blueprint: templateBlueprintSchema.optional().describe('Replace the template’s columns and tasks'),
        sync_from_container: z
          .object({
            container_kind: KIND,
            container_id: z.number().int().positive(),
            include_completed: z.boolean().optional(),
            dry_run: z.boolean().optional(),
          })
          .optional()
          .describe('Refresh the blueprint from a visible container instead of editing fields'),
      },
      annotations: UPDATE,
    },
    async (args) => {
      try {
        return await withWrite(ctx, async () => {
          if (!ctx.allowPrivate) {
            const peek = await callFamilyRoute<{ template: any }>({
              ...ctx,
              path: `/api/v1/templates/${encodeURIComponent(args.template_id)}`,
              tool: 'update_template',
            });
            if (!peek.template.isBuiltIn && peek.template.visibility === 'private') {
              throw new McpScopeError(`Template ${args.template_id} was not found.`);
            }
            if (args.visibility === 'private') {
              throw new McpScopeError('This MCP token cannot move items into private visibility.');
            }
          }

          if (args.sync_from_container) {
            const sync = args.sync_from_container;
            const result = await callFamilyRoute({
              ...ctx,
              path: `/api/v1/templates/${encodeURIComponent(args.template_id)}/sync-from-container`,
              method: 'POST',
              body: {
                containerKind: sync.container_kind,
                containerId: sync.container_id,
                includeCompleted: sync.include_completed,
                dryRun: sync.dry_run,
              },
              tool: 'update_template',
            });
            return jsonResult(result);
          }

          const body: Record<string, unknown> = {};
          if (args.title !== undefined) body.title = args.title;
          if (args.description !== undefined) body.description = args.description;
          if (args.category !== undefined) body.category = args.category;
          if (args.icon !== undefined) body.icon = args.icon;
          if (args.color !== undefined) body.color = args.color;
          if (args.visibility !== undefined) body.visibility = args.visibility;
          if (args.default_view !== undefined) body.defaultView = args.default_view;
          if (args.sort_mode !== undefined) body.sortMode = args.sort_mode;
          if (args.blueprint !== undefined) body.blueprint = args.blueprint;
          const res = await callFamilyRoute<{ template: any }>({
            ...ctx,
            path: `/api/v1/templates/${encodeURIComponent(args.template_id)}`,
            method: 'PATCH',
            body,
            tool: 'update_template',
          });
          return jsonResult({ template: res.template });
        });
      } catch (err) {
        return toolError(err);
      }
    },
  );
}
