// mcp/caller.ts
// How an MCP tool reaches a family's data: through the same /api/v1 routes the
// web app uses, not a parallel query path.
//
// The MCP endpoint is not a JWT-authenticated request, so to reuse the routes
// the caller mints a short-lived (60 s) JWT for the token's (family, user) —
// acting as exactly the person who minted the token — and dispatches it through
// Hono's own `app.fetch()`. That keeps zod validation, the
// `(visibility = 'family' OR owner_user_id = userId)` privacy boundary,
// `owner_user_id` provenance and the request logger identical to a browser
// call. There is no fallback to another member: a token always acts as its
// owner, so it can never see more than that user.
//
// `setInternalFetch` is wired once at boot by server.ts; the module holds no
// reference to the app itself, so there is no import cycle.
import jwt from 'jsonwebtoken';
import { jwtSecret } from '../auth';
import { log } from '../logger';

type InternalFetcher = (req: Request) => Promise<Response>;

let internalFetch: InternalFetcher | null = null;

/** Wire the running Hono app's fetch. Called once, at boot, from server.ts. */
export function setInternalFetch(fn: InternalFetcher): void {
  internalFetch = fn;
}

/** A non-2xx response from an underlying route, surfaced to the agent. */
export class McpRouteError extends Error {
  constructor(
    readonly status: number,
    readonly payload: unknown,
  ) {
    super(
      typeof payload === 'object' && payload && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : 'route error',
    );
    this.name = 'McpRouteError';
  }
}

export interface FamilyCallOptions {
  familyId: string;
  userId: string;
  /** Path under /api/v1, including any query string. */
  path: string;
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  /** For log lines only. */
  tool: string;
}

/** Call one family route as the token's user. Returns the parsed JSON body; throws McpRouteError on non-2xx. */
export async function callFamilyRoute<T = any>(options: FamilyCallOptions): Promise<T> {
  if (!internalFetch) throw new Error('MCP internal fetch is not installed');
  const { familyId, userId, path, method = 'GET', body, tool } = options;

  const token = jwt.sign({ userId, familyId }, jwtSecret(), { expiresIn: '60s' });
  const res = await internalFetch(
    new Request(`http://internal${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        // Marks the actor in the request log without a DB column.
        'X-Criblist-Via': 'mcp',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    log.warn('mcp tool call rejected by route', {
      event: 'mcp_route_error',
      tool,
      familyId,
      status: res.status,
    });
    throw new McpRouteError(res.status, parsed);
  }
  log.debug('mcp tool call completed', { event: 'mcp_call', tool, familyId, via: 'mcp' });
  return parsed as T;
}
