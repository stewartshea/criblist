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
  type ToolContext,
  fetchBootstrap,
  jsonResult,
  todayIso,
  toolError,
  withWrite,
} from './tool-kit';
import { callFamilyRoute } from './caller';

const VISIBILITY = z.enum(['private', 'family']);
const PRIORITY = z.enum(['low', 'normal', 'high', 'urgent']);
const VIEW = z.enum(['list', 'board']);
const KIND = z.enum(['list', 'project']);
const SMART_VIEW = z.enum(['my_day', 'starred', 'inbox', 'assigned', 'upcoming']);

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
    (task.notes ?? '').toLowerCase().includes(needle)
  );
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
            defaultView: p.defaultView,
            columns: p.columns.map((c) => c.title),
          })),
          lists: visibleLists.map((l) => ({
            id: l.id,
            title: l.title,
            visibility: l.visibility,
            projectId: l.projectId ?? null,
            defaultView: l.defaultView,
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
        'List the visible lists and projects, each with its Kanban columns. Filter by kind (list/project) and/or visibility (private/family).',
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
        'Search and filter tasks. Combine list_id, project_id, column_id, smart_view, completed, visibility, query (substring of title/notes) and label.',
      inputSchema: {
        list_id: z.number().int().positive().optional().describe('Only tasks in this list'),
        project_id: z.number().int().positive().optional().describe('Only tasks in this project'),
        column_id: z.number().int().positive().optional().describe('Only tasks in this Kanban column'),
        smart_view: SMART_VIEW.optional().describe('A smart view: my_day, starred, inbox, assigned, upcoming'),
        completed: z.boolean().optional().describe('Filter by completion (omit for both)'),
        visibility: VISIBILITY.optional().describe('Filter by visibility (private/family)'),
        query: z.string().optional().describe('Case-insensitive substring match on title or notes'),
        label: z.string().optional().describe('Only tasks carrying this label'),
        limit: z.number().int().positive().max(500).optional().describe('Max tasks to return (default 200)'),
      },
      annotations: READ,
    },
    async ({ list_id, project_id, column_id, smart_view, completed, visibility, query, label, limit }) => {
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
      description: 'Update a task’s fields, including moving it between columns by id or title.',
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
        labels: z.array(z.string()).optional(),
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
}
