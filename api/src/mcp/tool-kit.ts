// mcp/tool-kit.ts
// Shared building blocks for the CribList tool catalog: the result/error
// shapes, the token-scope guards, and the thin fetchers over the /api/v1 routes
// the web app already exposes. Every tool is a shell over `callFamilyRoute`, so
// nothing here opens a database directly and authorization stays the route's.
import { callFamilyRoute, McpRouteError } from './caller';
import type { McpScope } from './tokens';

export interface ToolContext {
  familyId: string;
  /** The user the token belongs to; every underlying route acts as this user. */
  userId: string;
  scopes: McpScope[];
  /** When false the token may only see and touch `family`-visible items. */
  allowPrivate: boolean;
}

/** Thrown when a write is attempted with a read-only token, or a private item is touched by a family-only token. */
export class McpScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpScopeError';
  }
}

export function canWrite(ctx: ToolContext): boolean {
  return ctx.scopes.includes('write');
}

/** Today as a calendar date (UTC), the form the `my_day_date` / `due_date` columns use. */
export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Route payload shapes (the bootstrap snapshot, minimal subset)
// ---------------------------------------------------------------------------

export interface RouteColumn {
  id: number;
  listId: number | null;
  projectId: number | null;
  title: string;
  color?: string | null;
  wipLimit?: number | null;
  /** Semantic lane role: `default` | `done` | `rejected`. */
  role?: 'default' | 'done' | 'rejected';
  position: number;
}

export type SortMode = 'manual' | 'label' | 'due' | 'priority' | 'alpha';

export interface RouteCustomField {
  id: number;
  key: string;
  name: string;
  fieldType: 'text' | 'number' | 'currency' | 'url' | 'date' | 'checkbox';
  visibility: 'private' | 'family';
  ownerUserId: string;
  position: number;
}

export interface RouteContainer {
  id: number;
  title: string;
  description?: string | null;
  icon?: string | null;
  color?: string | null;
  visibility: 'private' | 'family';
  ownerUserId: string;
  defaultView: 'list' | 'board';
  sortMode?: SortMode;
  customFieldIds?: number[];
  projectId?: number | null;
  archivedAt?: string | null;
  position: number;
  columns: RouteColumn[];
  [key: string]: unknown;
}

export interface RouteSubtask {
  id: number;
  taskId: number;
  title: string;
  completed: boolean;
  position: number;
}

export interface RouteComment {
  id: number;
  taskId: number;
  authorUserId: string | null;
  authorName: string | null;
  authorKind: 'user' | 'agent';
  body: string;
  transition: string | null;
  createdAt: string | null;
}

export interface RouteTask {
  id: number;
  listId: number | null;
  projectId: number | null;
  columnId: number | null;
  title: string;
  notes: string | null;
  visibility: 'private' | 'family';
  ownerUserId: string;
  assignedToUserId: string | null;
  priority: string;
  starred: boolean;
  myDayDate: string | null;
  dueDate: string | null;
  labels: string[];
  /** Custom field values keyed by stringified `custom_fields.id`. */
  customFields?: Record<string, string | number | boolean | null>;
  completed: boolean;
  position: number;
  subtasks: RouteSubtask[];
  subtaskCount: number;
  completedSubtaskCount: number;
  /** Present on the bootstrap snapshot: count of the task's comments. */
  commentCount?: number;
  /** Present on the bootstrap snapshot: the most recent comment, or null. */
  latestComment?: RouteComment | null;
  [key: string]: unknown;
}

export interface RouteMember {
  id: number;
  name: string;
  email: string | null;
  userId: string | null;
  role: string | null;
  [key: string]: unknown;
}

export interface BootstrapData {
  user: { id: string; email: string; firstName: string; lastName: string } | null;
  family: { id: string; name?: string; code?: string };
  members: RouteMember[];
  customFields?: RouteCustomField[];
  projects: RouteContainer[];
  lists: RouteContainer[];
  columns: RouteColumn[];
  tasks: RouteTask[];
  counts: Record<string, number>;
}

export async function fetchBootstrap(ctx: ToolContext): Promise<BootstrapData> {
  return callFamilyRoute<BootstrapData>({ ...ctx, path: '/api/v1/bootstrap', tool: 'bootstrap' });
}

// ---------------------------------------------------------------------------
// Result / error helpers
// ---------------------------------------------------------------------------

export function jsonResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload as Record<string, unknown>,
  };
}

function payloadMessage(payload: unknown): string {
  if (payload && typeof payload === 'object' && 'error' in payload) {
    return String((payload as { error: unknown }).error);
  }
  return 'unknown error';
}

/** A thrown route/scope error becomes a tool error the agent can read, not a crash. */
export function toolError(err: unknown) {
  const message =
    err instanceof McpRouteError
      ? `Request failed (${err.status}): ${payloadMessage(err.payload)}`
      : err instanceof Error
        ? err.message
        : 'Unknown error';
  return { isError: true as const, content: [{ type: 'text' as const, text: message }] };
}

/**
 * Run a write tool body only when the token may write. A read-only token gets a
 * clear refusal instead of a mutation; the check lives here rather than in each
 * tool so no future write tool can forget it.
 */
export async function withWrite<T>(ctx: ToolContext, fn: () => Promise<T>): Promise<T> {
  if (!canWrite(ctx)) {
    throw new McpScopeError('This MCP token is read-only. Mint a token with write scope to make changes.');
  }
  return fn();
}
