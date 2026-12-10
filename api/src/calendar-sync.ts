// calendar-sync.ts
// The calendar service: fetch -> parse -> cache, the background scheduler, and
// the privacy-enforced unified read used by the Calendar view and the MCP tools.
//
// Everything here takes the authenticated `userId`; the same predicate the rest
// of the API applies is enforced here:
//   feeds:  own feeds (with url) + household members' shared feeds (url: null)
//   tasks:  (visibility = 'family' OR owner_user_id = <userId>)
// A `private` feed is invisible to every other member, and a `busy_only` feed's
// event titles/locations/descriptions are replaced with `Busy`/null for them.
import { NAMESPACE_HOUSEHOLD_ID } from './db-core';
import type { SqliteFacade } from './db-core';
import { ensureRegistry, getFamilyClient } from './namespaces';
import { log } from './logger';
import { isoNow } from './workspace-core';
import {
  CalendarFetchError,
  fetchCalendarFeed,
  type DnsLookup,
  type FetchLike,
} from './calendar-fetch';
import { IcsParseError, normalizeTimezone, parseIcsEvents, type ParsedIcsEvent } from './calendar-ics';

export const DEFAULT_CALENDAR_SYNC_INTERVAL_MINUTES = 15;
export const MIN_CALENDAR_SYNC_INTERVAL_MINUTES = 5;
export const MAX_FEEDS_PER_USER = 10;
export const MAX_EVENT_RANGE_DAYS = 93;
export const MANUAL_SYNC_COOLDOWN_MS = 15_000;

export type ShareMode = 'private' | 'busy_only' | 'family';

// ---------------------------------------------------------------------------
// Household timezone
// ---------------------------------------------------------------------------
export async function getHouseholdTimezone(db: SqliteFacade): Promise<string> {
  const res = await db.execute({
    sql: 'SELECT timezone FROM households WHERE id = ? LIMIT 1',
    args: [NAMESPACE_HOUSEHOLD_ID],
  });
  const tz = (res.rows[0] as { timezone?: unknown } | undefined)?.timezone;
  return normalizeTimezone(typeof tz === 'string' ? tz : 'UTC');
}

export async function setHouseholdTimezone(db: SqliteFacade, timezone: string): Promise<string> {
  const tz = normalizeTimezone(timezone);
  await db.execute({
    sql: 'UPDATE households SET timezone = ?, updated_at = ? WHERE id = ?',
    args: [tz, isoNow(), NAMESPACE_HOUSEHOLD_ID],
  });
  return tz;
}

// ---------------------------------------------------------------------------
// Feed views (privacy-enforced)
// ---------------------------------------------------------------------------
export interface CalendarFeedView {
  id: number;
  ownerUserId: string;
  ownerName: string;
  ownerColor: string | null;
  name: string;
  /** Only ever non-null for the feed's owner. */
  url: string | null;
  color: string | null;
  shareMode: ShareMode;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  consecutiveErrors: number;
  isOwner: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

function asShareMode(value: unknown): ShareMode {
  return value === 'private' || value === 'family' ? value : 'busy_only';
}

function ownerNameFrom(row: Record<string, unknown>): string {
  if (row.member_name) return String(row.member_name);
  const name = [row.user_first_name, row.user_last_name].filter(Boolean).join(' ').trim();
  return name || 'Someone';
}

function feedView(row: Record<string, unknown>, userId: string): CalendarFeedView {
  const ownerUserId = String(row.owner_user_id);
  const isOwner = ownerUserId === userId;
  return {
    id: Number(row.id),
    ownerUserId,
    ownerName: ownerNameFrom(row),
    ownerColor: row.member_color == null ? null : String(row.member_color),
    name: String(row.name),
    // The URL is a bearer secret: never returned to a non-owner.
    url: isOwner ? String(row.url) : null,
    color: row.color == null ? null : String(row.color),
    shareMode: asShareMode(row.share_mode),
    enabled: Number(row.enabled) === 1,
    lastSyncedAt: row.last_synced_at == null ? null : String(row.last_synced_at),
    lastError: row.last_error == null ? null : String(row.last_error),
    consecutiveErrors: Number(row.consecutive_errors ?? 0),
    isOwner,
    createdAt: row.created_at == null ? null : String(row.created_at),
    updatedAt: row.updated_at == null ? null : String(row.updated_at),
  };
}

/**
 * The feeds `userId` may see: their own (with `url`) plus household members'
 * `busy_only`/`family` feeds (with `url: null`). A member's `private` feed is
 * never returned.
 */
export async function listVisibleFeeds(db: SqliteFacade, userId: string): Promise<CalendarFeedView[]> {
  const res = await db.execute({
    sql: `SELECT cf.*,
                 u.first_name AS user_first_name, u.last_name AS user_last_name,
                 fm.name AS member_name, fm.color AS member_color
          FROM calendar_feeds cf
          LEFT JOIN users u ON u.id = cf.owner_user_id
          LEFT JOIN family_members fm ON fm.user_id = cf.owner_user_id AND fm.household_id = ?
          WHERE cf.owner_user_id = ? OR cf.share_mode IN ('busy_only', 'family')
          ORDER BY cf.id`,
    args: [NAMESPACE_HOUSEHOLD_ID, userId],
  });
  return (res.rows as Record<string, unknown>[]).map((row) => feedView(row, userId));
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------
export interface SyncFeedOptions {
  fetchImpl?: FetchLike;
  dnsLookup?: DnsLookup;
  now?: Date;
  timeoutMs?: number;
}

export interface SyncFeedResult {
  ok: boolean;
  notModified: boolean;
  eventCount: number;
  error: string | null;
}

/** A sanitised message with no URL, path, or token in it. */
function sanitizeSyncError(error: unknown): string {
  if (error instanceof CalendarFetchError) return error.message;
  if (error instanceof IcsParseError) return error.message;
  return 'The calendar could not be synced';
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'unknown';
  }
}

/**
 * Fetch, parse, and atomically replace one feed's cached occurrences. On
 * success `etag`/`last_modified` are stored and the error counters reset; on
 * failure the sanitised message is recorded and `consecutive_errors` grows.
 * Returns null when the feed no longer exists.
 *
 * Concurrent calls for the same feed share one run: an "Add calendar" first
 * sync and the scheduled sweep must not fetch and write the same feed twice.
 */
const inFlightSyncs = new Map<number, Promise<SyncFeedResult | null>>();

export function syncFeed(
  db: SqliteFacade,
  feedId: number,
  options: SyncFeedOptions = {},
): Promise<SyncFeedResult | null> {
  const existing = inFlightSyncs.get(feedId);
  if (existing) return existing;
  const run = runSyncFeed(db, feedId, options).finally(() => {
    inFlightSyncs.delete(feedId);
  });
  inFlightSyncs.set(feedId, run);
  return run;
}

async function runSyncFeed(
  db: SqliteFacade,
  feedId: number,
  options: SyncFeedOptions = {},
): Promise<SyncFeedResult | null> {
  const res = await db.execute({ sql: 'SELECT * FROM calendar_feeds WHERE id = ? LIMIT 1', args: [feedId] });
  const feed = res.rows[0] as Record<string, unknown> | undefined;
  if (!feed) return null;

  const now = options.now ?? new Date();
  const attemptedAt = now.toISOString();
  try {
    const fetched = await fetchCalendarFeed(String(feed.url), {
      etag: feed.etag == null ? null : String(feed.etag),
      lastModified: feed.last_modified == null ? null : String(feed.last_modified),
      fetchImpl: options.fetchImpl,
      dnsLookup: options.dnsLookup,
      timeoutMs: options.timeoutMs,
    });

    if (fetched.notModified) {
      await db.execute({
        sql: `UPDATE calendar_feeds
                SET last_synced_at = ?, last_error = NULL, consecutive_errors = 0, updated_at = ?
              WHERE id = ?`,
        args: [attemptedAt, attemptedAt, feedId],
      });
      const count = await db.execute({
        sql: 'SELECT COUNT(*) AS n FROM calendar_events WHERE feed_id = ?',
        args: [feedId],
      });
      return { ok: true, notModified: true, eventCount: Number((count.rows[0] as { n?: unknown })?.n ?? 0), error: null };
    }

    const timezone = await getHouseholdTimezone(db);
    const events = parseIcsEvents(fetched.body ?? '', { timezone, now });

    await db.transaction(async (tx) => {
      await tx.execute({ sql: 'DELETE FROM calendar_events WHERE feed_id = ?', args: [feedId] });
      for (const event of events) {
        await tx.execute({
          sql: `INSERT INTO calendar_events
                  (feed_id, uid, title, location, description, starts_at, ends_at, start_date, end_date, all_day, status, busy)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            feedId,
            event.uid,
            event.title,
            event.location,
            event.description,
            event.startsAt,
            event.endsAt,
            event.startDate,
            event.endDate,
            event.allDay ? 1 : 0,
            event.status,
            event.busy ? 1 : 0,
          ],
        });
      }
      await tx.execute({
        sql: `UPDATE calendar_feeds
                SET etag = ?, last_modified = ?, last_synced_at = ?, last_error = NULL,
                    consecutive_errors = 0, updated_at = ?
              WHERE id = ?`,
        args: [fetched.etag, fetched.lastModified, attemptedAt, attemptedAt, feedId],
      });
    });

    return { ok: true, notModified: false, eventCount: events.length, error: null };
  } catch (error) {
    const message = sanitizeSyncError(error);
    try {
      await db.execute({
        sql: `UPDATE calendar_feeds
                SET last_error = ?, consecutive_errors = consecutive_errors + 1, updated_at = ?
              WHERE id = ?`,
        args: [message, attemptedAt, feedId],
      });
    } catch {
      // A failed bookkeeping write must not mask the original error.
    }
    log.warn('calendar feed sync failed', {
      event: 'calendar_sync_failed',
      feedId,
      host: safeHostname(String(feed.url)),
      err: error,
    });
    return { ok: false, notModified: false, eventCount: 0, error: message };
  }
}

/**
 * How long "Add calendar" waits for the first sync before returning. A slow or
 * large feed must never hold the HTTP response past the client timeout (axios
 * aborts at 15s) and make a created feed look like a failed add; past the
 * budget the sync continues in the background and the client polls the row.
 */
export const DEFAULT_INITIAL_SYNC_BUDGET_MS = 3000;

export function initialSyncBudgetMs(): number {
  const raw = process.env.CALENDAR_INITIAL_SYNC_BUDGET_MS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_INITIAL_SYNC_BUDGET_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_INITIAL_SYNC_BUDGET_MS;
}

export interface InitialSyncOutcome {
  /** The completed sync, or null when it is still running in the background. */
  result: SyncFeedResult | null;
  /** True when the budget elapsed and the sync is continuing in the background. */
  pending: boolean;
}

/**
 * Start a feed's first sync and wait at most `budgetMs`. If it finishes in time
 * the real result is returned; otherwise the sync keeps running (never lost)
 * and `pending: true` is returned immediately.
 */
export async function initialFeedSync(
  db: SqliteFacade,
  feedId: number,
  budgetMs: number = initialSyncBudgetMs(),
): Promise<InitialSyncOutcome> {
  const run = syncFeed(db, feedId);
  // The background continuation must never surface as an unhandled rejection.
  void run.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<'pending'>((resolve) => {
    timer = setTimeout(() => resolve('pending'), budgetMs);
  });
  try {
    const outcome = await Promise.race([run, pending]);
    if (outcome === 'pending') return { result: null, pending: true };
    return { result: outcome, pending: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The configured background interval, in minutes. 0 disables polling. */
export function calendarSyncIntervalMinutes(): number {
  const raw = process.env.CALENDAR_SYNC_INTERVAL_MINUTES;
  if (raw === undefined || raw.trim() === '') return DEFAULT_CALENDAR_SYNC_INTERVAL_MINUTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_CALENDAR_SYNC_INTERVAL_MINUTES;
  if (n === 0) return 0;
  return Math.max(MIN_CALENDAR_SYNC_INTERVAL_MINUTES, Math.trunc(n));
}

/** Exponential backoff: a feed with `errors` consecutive failures waits `interval * min(2^errors, 16)`. */
function dueForSync(
  feed: Record<string, unknown>,
  now: Date,
  intervalMinutes: number,
): boolean {
  const errors = Number(feed.consecutive_errors ?? 0);
  if (errors <= 0) return true;
  const backoffMs = intervalMinutes * 60_000 * Math.min(2 ** errors, 16);
  const lastAttempt = Date.parse(String(feed.updated_at ?? feed.last_synced_at ?? '')) || 0;
  if (lastAttempt === 0) return true;
  return now.getTime() - lastAttempt >= backoffMs;
}

export interface SyncAllOptions {
  fetchImpl?: FetchLike;
  dnsLookup?: DnsLookup;
  now?: Date;
  intervalMinutes?: number;
}

/**
 * Sync every due, enabled feed across active families. Mirrors
 * `purgeAllFamilies`: iterate the registry, open each family namespace, and act.
 */
export async function syncAllFamilies(
  options: SyncAllOptions = {},
): Promise<{ families: number; synced: number; failed: number }> {
  const registry = await ensureRegistry();
  const families = await registry.execute({
    sql: "SELECT family_id FROM families WHERE status = 'active'",
    args: [],
  });
  const configured = calendarSyncIntervalMinutes();
  const intervalMinutes =
    options.intervalMinutes ?? (configured > 0 ? configured : DEFAULT_CALENDAR_SYNC_INTERVAL_MINUTES);
  const now = options.now ?? new Date();

  let synced = 0;
  let failed = 0;
  let familyCount = 0;

  for (const row of families.rows as Array<{ family_id: string }>) {
    const familyId = String(row.family_id);
    let db: SqliteFacade;
    try {
      db = getFamilyClient(familyId);
    } catch (error) {
      log.warn('calendar sync skipped an unavailable family', {
        event: 'calendar_sync_skipped',
        familyId,
        err: error,
      });
      continue;
    }
    familyCount++;
    const feeds = await db.execute({ sql: 'SELECT * FROM calendar_feeds WHERE enabled = 1', args: [] });
    for (const feed of feeds.rows as Record<string, unknown>[]) {
      if (!dueForSync(feed, now, intervalMinutes)) continue;
      const result = await syncFeed(db, Number(feed.id), {
        fetchImpl: options.fetchImpl,
        dnsLookup: options.dnsLookup,
        now,
      });
      if (result?.ok) synced++;
      else failed++;
    }
  }
  return { families: familyCount, synced, failed };
}

// ---------------------------------------------------------------------------
// Unified range query
// ---------------------------------------------------------------------------
export interface CalendarEventView {
  id: number;
  feedId: number;
  feedName: string;
  feedColor: string | null;
  ownerUserId: string;
  ownerName: string;
  ownerColor: string | null;
  uid: string;
  title: string;
  location: string | null;
  description: string | null;
  startsAt: string;
  endsAt: string;
  startDate: string;
  endDate: string;
  allDay: boolean;
  status: string;
  busy: boolean;
  redacted: boolean;
}

export interface CalendarTaskView {
  id: number;
  title: string;
  dueDate: string;
  completed: boolean;
  priority: string;
  visibility: string;
  ownerUserId: string;
  assignedToUserId: string | null;
  listId: number | null;
  projectId: number | null;
  containerTitle: string | null;
}

export interface AvailabilityEntry {
  busyCount: number;
  eventCount: number;
  taskCount: number;
  busyMembers: Array<{ userId: string; name: string; color: string | null; count: number }>;
}

export interface CalendarRange {
  from: string;
  to: string;
  timezone: string;
  feeds: CalendarFeedView[];
  events: CalendarEventView[];
  tasks: CalendarTaskView[];
  availability: Record<string, AvailabilityEntry>;
}

function enumerateDays(from: string, to: string): string[] {
  const days: string[] = [];
  let cursor = from;
  // The route caps the span at 93 days, so this loop is always small.
  while (cursor <= to) {
    days.push(cursor);
    const [y, m, d] = cursor.split('-').map(Number);
    const next = new Date(Date.UTC(y as number, (m as number) - 1, (d as number) + 1));
    cursor = `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`;
  }
  return days;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Per-day busy/event/task counts and the members contributing busy events. */
export function computeAvailability(
  from: string,
  to: string,
  events: CalendarEventView[],
  tasks: CalendarTaskView[],
): Record<string, AvailabilityEntry> {
  const out: Record<string, AvailabilityEntry> = {};
  for (const day of enumerateDays(from, to)) {
    out[day] = { busyCount: 0, eventCount: 0, taskCount: 0, busyMembers: [] };
  }
  const membersByDay = new Map<string, Map<string, { userId: string; name: string; color: string | null; count: number }>>();

  for (const event of events) {
    const start = event.startDate > from ? event.startDate : from;
    const end = event.endDate < to ? event.endDate : to;
    for (const day of enumerateDays(start, end)) {
      const entry = out[day];
      if (!entry) continue;
      entry.eventCount++;
      if (event.busy) {
        entry.busyCount++;
        let members = membersByDay.get(day);
        if (!members) {
          members = new Map();
          membersByDay.set(day, members);
        }
        const current = members.get(event.ownerUserId) ?? {
          userId: event.ownerUserId,
          name: event.ownerName,
          color: event.ownerColor,
          count: 0,
        };
        current.count++;
        members.set(event.ownerUserId, current);
      }
    }
  }

  for (const task of tasks) {
    const entry = out[task.dueDate];
    if (entry) entry.taskCount++;
  }

  for (const [day, members] of membersByDay) {
    const entry = out[day];
    if (entry) entry.busyMembers = [...members.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  return out;
}

function calendarTaskView(row: Record<string, unknown>): CalendarTaskView {
  return {
    id: Number(row.id),
    title: String(row.title),
    dueDate: String(row.due_date),
    completed: Number(row.completed) === 1,
    priority: String(row.priority ?? 'normal'),
    visibility: String(row.visibility ?? 'family'),
    ownerUserId: String(row.owner_user_id),
    assignedToUserId: row.assigned_to_user_id == null ? null : String(row.assigned_to_user_id),
    listId: row.list_id == null ? null : Number(row.list_id),
    projectId: row.project_id == null ? null : Number(row.project_id),
    containerTitle: row.container_title == null ? null : String(row.container_title),
  };
}

export interface QueryCalendarRangeOptions {
  from: string;
  to: string;
}

/**
 * The privacy-enforced unified read: visible feeds, their events (with
 * `busy_only` redaction for non-owners), visibility-filtered due tasks, and
 * per-day availability.
 */
export async function queryCalendarRange(
  db: SqliteFacade,
  userId: string,
  options: QueryCalendarRangeOptions,
): Promise<CalendarRange> {
  const { from, to } = options;
  const timezone = await getHouseholdTimezone(db);
  const feeds = await listVisibleFeeds(db, userId);
  const feedMeta = new Map(feeds.map((feed) => [feed.id, feed]));

  const events: CalendarEventView[] = [];
  if (feeds.length > 0) {
    const placeholders = feeds.map(() => '?').join(',');
    const res = await db.execute({
      sql: `SELECT * FROM calendar_events
            WHERE feed_id IN (${placeholders}) AND start_date <= ? AND end_date >= ?
            ORDER BY start_date, starts_at, id`,
      args: [...feeds.map((f) => f.id), to, from],
    });
    for (const row of res.rows as Record<string, unknown>[]) {
      const feed = feedMeta.get(Number(row.feed_id));
      if (!feed) continue;
      const redact = feed.shareMode === 'busy_only' && !feed.isOwner;
      events.push({
        id: Number(row.id),
        feedId: Number(row.feed_id),
        feedName: feed.name,
        feedColor: feed.color,
        ownerUserId: feed.ownerUserId,
        ownerName: feed.ownerName,
        ownerColor: feed.ownerColor,
        uid: String(row.uid),
        title: redact ? 'Busy' : String(row.title),
        location: redact ? null : row.location == null ? null : String(row.location),
        description: redact ? null : row.description == null ? null : String(row.description),
        startsAt: String(row.starts_at),
        endsAt: String(row.ends_at),
        startDate: String(row.start_date),
        endDate: String(row.end_date),
        allDay: Number(row.all_day) === 1,
        status: String(row.status ?? 'confirmed'),
        busy: Number(row.busy) === 1,
        redacted: redact,
      });
    }
  }

  const taskRes = await db.execute({
    sql: `SELECT t.*, COALESCE(l.title, p.title) AS container_title
          FROM tasks t
          LEFT JOIN lists l ON l.id = t.list_id AND (l.visibility = 'family' OR l.owner_user_id = ?)
          LEFT JOIN projects p ON p.id = t.project_id AND (p.visibility = 'family' OR p.owner_user_id = ?)
          WHERE t.due_date IS NOT NULL AND t.due_date >= ? AND t.due_date <= ?
            AND (t.visibility = 'family' OR t.owner_user_id = ?)
            AND (t.list_id IS NULL OR t.list_id IN (
                  SELECT id FROM lists
                  WHERE deleted_at IS NULL AND archived_at IS NULL
                    AND (visibility = 'family' OR owner_user_id = ?)
                    AND (project_id IS NULL OR project_id IN (
                      SELECT id FROM projects
                      WHERE deleted_at IS NULL AND archived_at IS NULL
                        AND (visibility = 'family' OR owner_user_id = ?)
                    ))
                ))
            AND (t.project_id IS NULL OR t.project_id IN (
                  SELECT id FROM projects
                  WHERE deleted_at IS NULL AND archived_at IS NULL
                    AND (visibility = 'family' OR owner_user_id = ?)
                ))
          ORDER BY t.due_date, t.position, t.id`,
    args: [userId, userId, from, to, userId, userId, userId, userId],
  });
  const tasks = (taskRes.rows as Record<string, unknown>[]).map(calendarTaskView);

  return {
    from,
    to,
    timezone,
    feeds,
    events,
    tasks,
    availability: computeAvailability(from, to, events, tasks),
  };
}

export type { ParsedIcsEvent };
