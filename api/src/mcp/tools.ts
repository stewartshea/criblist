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

const VISIBILITY = z.enum(['private', 'family']);
const PRIORITY = z.enum(['low', 'normal', 'high', 'urgent']);
const VIEW = z.enum(['list', 'board']);
const KIND = z.enum(['list', 'project']);
const SMART_VIEW = z.enum(['my_day', 'starred', 'inbox', 'assigned', 'upcoming']);
const SORT_MODE = z.enum(['manual', 'label', 'due', 'priority', 'alpha']);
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
          projects: visibleProjects.map((p) => ({
            id: p.id,
            title: p.title,
            visibility: p.visibility,
            sortMode: p.sortMode ?? 'manual',
            defaultView: p.defaultView,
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
        'Search and filter tasks. Combine list_id, project_id, column_id, smart_view, completed, visibility, query (substring of title/notes) and label. Order with sort_by and restrict to untagged work with unlabeled_only.',
      inputSchema: {
        list_id: z.number().int().positive().optional().describe('Only tasks in this list'),
        project_id: z.number().int().positive().optional().describe('Only tasks in this project'),
        column_id: z.number().int().positive().optional().describe('Only tasks in this Kanban column'),
        smart_view: SMART_VIEW.optional().describe('A smart view: my_day, starred, inbox, assigned, upcoming'),
        completed: z.boolean().optional().describe('Filter by completion (omit for both)'),
        visibility: VISIBILITY.optional().describe('Filter by visibility (private/family)'),
        query: z.string().optional().describe('Case-insensitive substring match on title, notes, labels, or subtask titles'),
        label: z.string().optional().describe('Only tasks carrying this label'),
        unlabeled_only: z.boolean().optional().describe('Only tasks carrying no labels'),
        sort_by: SORT_MODE.optional().describe(
          'Order results: manual (position), label (first label A–Z, unlabeled last), due, priority (urgent→low), alpha (title A–Z)',
        ),
        limit: z.number().int().positive().max(500).optional().describe('Max tasks to return (default 200)'),
      },
      annotations: READ,
    },
    async ({ list_id, project_id, column_id, smart_view, completed, visibility, query, label, unlabeled_only, sort_by, limit }) => {
      try {
        const bootstrap = await fetchBootstrap(ctx);
        const today = todayIso();
        let tasks = bootstrap.tasks.filter((t) => ctx.allowPrivate || t.visibility === 'family');

        if (list_id !== undefined) tasks = tasks.filter((t) => t.listId === list_id);
        if (project_id !== undefined) tasks = tasks.filter((t) => t.projectId === project_id);
        if (column_id !== undefined) tasks = tasks.filter((t) => t.columnId === column_id);
        if (completed !== undefined) tasks = tasks.filter((t) => t.completed === completed);
        if (visibility !== undefined) tasks = tasks.filter((t) => t.visibility === visibility);
        if (query) tasks = tasks.filter((t) => taskMatchesQuery(t, query));
        if (label) tasks = tasks.filter((t) => t.labels.some((l) => l.toLowerCase() === label.toLowerCase()));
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
      description: 'Full detail for one task: its fields, subtasks, current column and assignee.',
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
        return jsonResult({
          task,
          column: column ? { id: column.id, title: column.title } : null,
          assignee: assignee ? { id: assignee.id, name: assignee.name, email: assignee.email } : null,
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
        'Move a task card to a column by id or title (e.g. "In Progress", "Done"). Moving to the "Done" column marks the task complete and moving out of it reopens the task.',
      inputSchema: {
        task_id: z.number().int().positive().describe('The task id'),
        column_id: z.number().int().positive().optional().describe('Destination column id'),
        column_title: z.string().optional().describe('Destination column title (used when column_id is absent)'),
      },
      annotations: UPDATE,
    },
    async ({ task_id, column_id, column_title }) => {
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

          const updated = await callFamilyRoute<{ task: RouteTask }>({
            ...ctx,
            path: `/api/v1/tasks/${task_id}`,
            method: 'PATCH',
            body: { columnId: destination },
            tool: 'move_task_column',
          });
          return jsonResult({ task: updated.task });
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
        'Update a visible list or project — its title, visibility, default_view and/or persisted sort_mode. Setting sort_mode to "label" is how an agent organizes a shared list by store so every household device sees the grouping.',
      inputSchema: {
        kind: KIND.describe('list or project'),
        container_id: z.number().int().positive().describe('The container id'),
        title: z.string().min(1).optional(),
        visibility: VISIBILITY.optional().describe('private | family'),
        default_view: VIEW.optional().describe('list | board'),
        sort_mode: SORT_MODE.optional().describe('manual | label | due | priority | alpha'),
      },
      annotations: UPDATE,
    },
    async ({ kind, container_id, title, visibility, default_view, sort_mode }) => {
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

          const body: Record<string, unknown> = {};
          if (title !== undefined) body.title = title;
          if (visibility !== undefined) body.visibility = visibility;
          if (default_view !== undefined) body.defaultView = default_view;
          if (sort_mode !== undefined) body.sortMode = sort_mode;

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
