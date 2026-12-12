// server.ts
// Wires the Hono app: observability, CORS, the auth guard, and every route
// group. Exports the app for tests; binds a port only when run directly.
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';

import { requireAuth, jwtSecret, PUBLIC_AUTH_PATHS, type AuthEnv } from './auth';
import { getDataDir, getMasterKeyHex } from './db-core';
import { closeAllClients, ensureRegistry } from './namespaces';
import { bootstrapAdmin } from './authz';
import { seedSmtpFromEnv } from './mail';
import { log } from './logger';
import { onError, onNotFound, requestLogger } from './request-log';
import { purgeAllFamilies } from './trash';
import { calendarSyncIntervalMinutes, syncAllFamilies } from './calendar-sync';
import { notificationSweepIntervalMinutes, sendDueNotificationDigests } from './notifications';

import { authRoutes } from './routes/auth';
import { familyRoutes } from './routes/families';
import { settingsRoutes } from './routes/settings';
import { templateRoutes } from './routes/templates';
import { workspaceRoutes } from './routes/workspace';
import { publicCalendarRoutes, calendarRoutes } from './routes/calendars';
import { publicWishlistRoutes, wishlistShareRoutes } from './routes/wishlists';
import { weatherRoutes } from './routes/weather';
import { notificationRoutes, publicNotificationRoutes } from './routes/notifications';
import mcpRoutes from './routes/mcp';
import { createMcpEndpoint } from './mcp/handler';
import { setInternalFetch } from './mcp/caller';

const app = new Hono<AuthEnv>();

// Middleware. requestLogger() runs first so every downstream handler — including
// requireAuth's 401s and the terminal error handler — has a correlation id.
app.use('*', requestLogger());
app.use(cors());
app.use(secureHeaders());

app.onError(onError);
app.notFound(onNotFound);

// Auth guard: every /api/v1 request needs a valid Bearer JWT, except the
// public auth endpoints (register, login).
app.use('/api/v1/*', async (c, next) => {
  if (PUBLIC_AUTH_PATHS.has(c.req.path)) return next();
  return requireAuth(c, next);
});

// Health check endpoints
app.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));
app.get('/ready', (c) => c.json({ status: 'ready', timestamp: new Date().toISOString() }));

// API routes
app.route('/api/v1/auth', authRoutes);
app.route('/api/v1/families', familyRoutes);
// Agent access token management (personal MCP tokens), under the JWT guard.
app.route('/api/v1/mcp', mcpRoutes);
// Platform-admin instance settings + read-only system/registry views.
app.route('/api/v1/settings', settingsRoutes);
// Reusable List & Project templates (built-in gallery + custom templates).
app.route('/api/v1/templates', templateRoutes);
// Calendar sync: outbound ICS tokens, inbound feeds, the unified range, and the
// household timezone. Mounted before the catch-all workspace group.
app.route('/api/v1/calendars', calendarRoutes);
// Weather for the My Day briefing + Day Planner (household location, Open-Meteo
// forecast and geocoding). Mounted before the catch-all workspace group.
app.route('/api/v1/weather', weatherRoutes);
// Per-user daily/weekly email digest preferences and the preview-send endpoint.
app.route('/api/v1/notifications', notificationRoutes);
// Public outbound ICS subscription — deliberately outside /api/v1: it
// authenticates with a SHA-256-hashed `cl_cal_` token in the registry, not a JWT.
app.route('/api/cal', publicCalendarRoutes);
// Public wishlist / registry guest view — also outside /api/v1, authenticating
// with a SHA-256-hashed `cl_wish_` token rather than a JWT.
app.route('/api/wish', publicWishlistRoutes);
// Public one-click unsubscribe for email digests — outside /api/v1, verifying a
// signed purpose-scoped token rather than a JWT.
app.route('/api/notifications', publicNotificationRoutes);
// Authenticated wishlist-share management (/lists/:id/share, /tasks/:id/claim).
// Mounted before the workspace catch-all so its nested paths win.
app.route('/api/v1', wishlistShareRoutes);
// workspaceRoutes owns /api/v1/bootstrap, /projects, /lists, /columns, /tasks,
// /subtasks. Mounted last so the more specific groups above win.
app.route('/api/v1', workspaceRoutes);

// MCP tool server. Deliberately outside /api/v1: it authenticates itself with an
// opaque agent token, not a JWT, and turns Streamable HTTP JSON-RPC into calls
// against the same routes the web app uses.
app.all('/mcp', createMcpEndpoint());
// Let MCP tools dispatch through this same app (see mcp/caller.ts), so a tool
// call is an ordinary route call with the same validation and authorization.
setInternalFetch((req) => Promise.resolve(app.fetch(req)));

// Root endpoint
app.get('/', (c) =>
  c.json({
    message: 'Welcome to the Criblist API',
    version: '1.0.0',
    description: 'Self-hosted family lists, projects, and kanban',
  }),
);

export default app;

const port = Number(process.env.PORT || 3010);

// Do not bind a port when imported by the test suite (vitest sets NODE_ENV=test);
// tests exercise the app via app.fetch and must not race for the listener.
if (process.env.NODE_ENV !== 'test') {
  // Resolve the required secrets before binding a port. A process that serves
  // traffic without a usable master key can only fail later, on first write,
  // with the port already accepting connections.
  getMasterKeyHex();
  jwtSecret();

  const shutdown = (signal: string) => {
    log.info('shutting down', { event: 'shutdown', signal });
    try {
      closeAllClients();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // The registry is opened before the listener is bound, so a pod with an
  // unwritable data volume exits instead of accepting traffic that 500s.
  void (async () => {
    try {
      await ensureRegistry();
      // Seed SMTP settings from the environment the first time (no-op once set).
      await seedSmtpFromEnv();
      await bootstrapAdmin();
      // Purge anything whose retention window elapsed while the API was down,
      // then check again every six hours. A household app is not high-traffic;
      // a timer plus the purge on GET /trash is enough, with no scheduler.
      await purgeAllFamilies();
      setInterval(() => void purgeAllFamilies(), 6 * 60 * 60 * 1000).unref();

      // Poll connected calendars on an interval (default 15 min, min 5, 0
      // disables). A first pass runs now so a restart picks up changes quickly.
      const calendarMinutes = calendarSyncIntervalMinutes();
      if (calendarMinutes > 0) {
        void syncAllFamilies();
        setInterval(() => void syncAllFamilies(), calendarMinutes * 60 * 1000).unref();
      }

      // Email digests: sweep for due daily/weekly digests on an interval
      // (default 15 min, 0 disables). A no-op when SMTP is unconfigured.
      const notificationMinutes = notificationSweepIntervalMinutes();
      if (notificationMinutes > 0) {
        void sendDueNotificationDigests();
        setInterval(() => void sendDueNotificationDigests(), notificationMinutes * 60 * 1000).unref();
      }
    } catch (error) {
      log.error('registry database could not be opened — exiting', {
        event: 'boot_failed',
        dataDir: getDataDir(),
        err: error,
      });
      process.exit(1);
    }

    serve({ fetch: app.fetch, port }, (info) => {
      log.info('server listening', {
        event: 'server_start',
        port: info.port,
        dataDir: getDataDir(),
        env: process.env.NODE_ENV ?? 'development',
      });
    });
  })();
}
