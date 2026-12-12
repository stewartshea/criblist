// notifications.ts
// The daily/weekly email digest engine.
//
// Two responsibilities:
//   1. Assemble a privacy-enforced digest for one recipient from the tasks they
//      are allowed to see. The inner visibility predicate is the same one the
//      rest of the API enforces — `(visibility = 'family' OR owner_user_id = ?)`
//      bound to the recipient's userId — plus the container subquery that hides
//      tasks in soft-deleted/archived or another member's private lists and
//      projects (matching calendar-sync.ts).
//   2. Run the background sweep that decides who is due for a digest and sends
//      it, with a `last_*_sent_date` idempotency guard so a sweep that runs
//      every few minutes never double-sends in one local day.
//
// Dates, hours and weekdays are always evaluated in the household's configured
// IANA timezone, never the server's.
import jwt from 'jsonwebtoken';
import type { SqliteFacade } from './db-core';
import { ensureRegistry, getFamilyClient } from './namespaces';
import { log } from './logger';
import { jwtSecret } from './auth';
import { baseUrl, getAppSettings, sendMail, smtpConfigured, type AppSettings } from './mail';
import { renderTaskDigestEmail, type DigestTaskLine } from './mail-templates';
import { getHouseholdTimezone } from './calendar-sync';
import { normalizeTimezone } from './calendar-ics';

// ---------------------------------------------------------------------------
// Preferences
// ---------------------------------------------------------------------------
export type NotificationScope = 'all' | 'assigned_or_private' | 'assigned' | 'family';
export const NOTIFICATION_SCOPES: NotificationScope[] = ['all', 'assigned_or_private', 'assigned', 'family'];
export const APPROACHING_DAY_OPTIONS = [1, 3, 7, 14] as const;
export const DIGEST_CADENCES = ['daily', 'weekly'] as const;
export type DigestCadence = (typeof DIGEST_CADENCES)[number];

/** The cap on the "My Day & Starred" catch-all section, so a busy inbox stays readable. */
export const MAX_STARRED_MY_DAY = 10;
/** How many recent completions the weekly recap lists (the count is always shown). */
export const MAX_WEEKLY_COMPLETIONS = 5;
/** The weekly recap window, in days. */
export const WEEKLY_WINDOW_DAYS = 7;

export interface NotificationPreferences {
  userId: string;
  dailyEnabled: boolean;
  weeklyEnabled: boolean;
  /** 0..23, evaluated in the household timezone. */
  deliveryHour: number;
  /** 0..6, 0 = Sunday, evaluated in the household timezone. */
  weeklyDay: number;
  scope: NotificationScope;
  approachingDays: number;
  includeOverdue: boolean;
  includeApproaching: boolean;
  includeStarredMyDay: boolean;
  includeWeeklySummary: boolean;
  skipWhenEmpty: boolean;
  lastDailySentDate: string | null;
  lastWeeklySentDate: string | null;
  lastSentAt: string | null;
  lastError: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export function defaultNotificationPreferences(userId: string): NotificationPreferences {
  return {
    userId,
    dailyEnabled: false,
    weeklyEnabled: false,
    deliveryHour: 7,
    weeklyDay: 1,
    scope: 'all',
    approachingDays: 3,
    includeOverdue: true,
    includeApproaching: true,
    includeStarredMyDay: true,
    includeWeeklySummary: true,
    skipWhenEmpty: true,
    lastDailySentDate: null,
    lastWeeklySentDate: null,
    lastSentAt: null,
    lastError: null,
    createdAt: null,
    updatedAt: null,
  };
}

function bool(value: unknown, fallback: boolean): boolean {
  if (value === null || value === undefined) return fallback;
  return Number(value) === 1;
}

function normalizeScope(value: unknown): NotificationScope {
  return NOTIFICATION_SCOPES.includes(value as NotificationScope) ? (value as NotificationScope) : 'all';
}

function normalizeApproachingDays(value: unknown): number {
  const n = Number(value);
  return (APPROACHING_DAY_OPTIONS as readonly number[]).includes(n) ? n : 3;
}

function clampHour(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : 7;
}

function clampWeekday(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 6 ? n : 1;
}

function preferencesFromRow(userId: string, row: Record<string, unknown>): NotificationPreferences {
  return {
    userId,
    dailyEnabled: bool(row.daily_enabled, false),
    weeklyEnabled: bool(row.weekly_enabled, false),
    deliveryHour: clampHour(row.delivery_hour),
    weeklyDay: clampWeekday(row.weekly_day),
    scope: normalizeScope(row.scope),
    approachingDays: normalizeApproachingDays(row.approaching_days),
    includeOverdue: bool(row.include_overdue, true),
    includeApproaching: bool(row.include_approaching, true),
    includeStarredMyDay: bool(row.include_starred_my_day, true),
    includeWeeklySummary: bool(row.include_weekly_summary, true),
    skipWhenEmpty: bool(row.skip_when_empty, true),
    lastDailySentDate: row.last_daily_sent_date == null ? null : String(row.last_daily_sent_date),
    lastWeeklySentDate: row.last_weekly_sent_date == null ? null : String(row.last_weekly_sent_date),
    lastSentAt: row.last_sent_at == null ? null : String(row.last_sent_at),
    lastError: row.last_error == null ? null : String(row.last_error),
    createdAt: row.created_at == null ? null : String(row.created_at),
    updatedAt: row.updated_at == null ? null : String(row.updated_at),
  };
}

/** The caller's preferences, or the defaults when they have never saved any. */
export async function getNotificationPreferences(
  db: SqliteFacade,
  userId: string,
): Promise<NotificationPreferences> {
  const res = await db.execute({
    sql: 'SELECT * FROM notification_preferences WHERE user_id = ? LIMIT 1',
    args: [userId],
  });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  return row ? preferencesFromRow(userId, row) : defaultNotificationPreferences(userId);
}

export interface NotificationPreferencesPatch {
  dailyEnabled?: boolean;
  weeklyEnabled?: boolean;
  deliveryHour?: number;
  weeklyDay?: number;
  scope?: NotificationScope;
  approachingDays?: number;
  includeOverdue?: boolean;
  includeApproaching?: boolean;
  includeStarredMyDay?: boolean;
  includeWeeklySummary?: boolean;
  skipWhenEmpty?: boolean;
}

/**
 * Upsert the caller's preferences. Only fields present in `patch` change, so a
 * partial save never resets the rest. created_at is stamped on first insert and
 * preserved on update; updated_at always moves.
 */
export async function updateNotificationPreferences(
  db: SqliteFacade,
  userId: string,
  patch: NotificationPreferencesPatch,
): Promise<NotificationPreferences> {
  const current = await getNotificationPreferences(db, userId);
  const next = {
    ...current,
    ...('dailyEnabled' in patch ? { dailyEnabled: Boolean(patch.dailyEnabled) } : {}),
    ...('weeklyEnabled' in patch ? { weeklyEnabled: Boolean(patch.weeklyEnabled) } : {}),
    ...(patch.deliveryHour !== undefined ? { deliveryHour: clampHour(patch.deliveryHour) } : {}),
    ...(patch.weeklyDay !== undefined ? { weeklyDay: clampWeekday(patch.weeklyDay) } : {}),
    ...(patch.scope !== undefined ? { scope: normalizeScope(patch.scope) } : {}),
    ...(patch.approachingDays !== undefined
      ? { approachingDays: normalizeApproachingDays(patch.approachingDays) }
      : {}),
    ...('includeOverdue' in patch ? { includeOverdue: Boolean(patch.includeOverdue) } : {}),
    ...('includeApproaching' in patch ? { includeApproaching: Boolean(patch.includeApproaching) } : {}),
    ...('includeStarredMyDay' in patch ? { includeStarredMyDay: Boolean(patch.includeStarredMyDay) } : {}),
    ...('includeWeeklySummary' in patch ? { includeWeeklySummary: Boolean(patch.includeWeeklySummary) } : {}),
    ...('skipWhenEmpty' in patch ? { skipWhenEmpty: Boolean(patch.skipWhenEmpty) } : {}),
  };

  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO notification_preferences
            (user_id, daily_enabled, weekly_enabled, delivery_hour, weekly_day, scope, approaching_days,
             include_overdue, include_approaching, include_starred_my_day, include_weekly_summary,
             skip_when_empty, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            daily_enabled = excluded.daily_enabled,
            weekly_enabled = excluded.weekly_enabled,
            delivery_hour = excluded.delivery_hour,
            weekly_day = excluded.weekly_day,
            scope = excluded.scope,
            approaching_days = excluded.approaching_days,
            include_overdue = excluded.include_overdue,
            include_approaching = excluded.include_approaching,
            include_starred_my_day = excluded.include_starred_my_day,
            include_weekly_summary = excluded.include_weekly_summary,
            skip_when_empty = excluded.skip_when_empty,
            updated_at = excluded.updated_at`,
    args: [
      userId,
      next.dailyEnabled ? 1 : 0,
      next.weeklyEnabled ? 1 : 0,
      next.deliveryHour,
      next.weeklyDay,
      next.scope,
      next.approachingDays,
      next.includeOverdue ? 1 : 0,
      next.includeApproaching ? 1 : 0,
      next.includeStarredMyDay ? 1 : 0,
      next.includeWeeklySummary ? 1 : 0,
      next.skipWhenEmpty ? 1 : 0,
      current.createdAt ?? now,
      now,
    ],
  });
  return getNotificationPreferences(db, userId);
}

// ---------------------------------------------------------------------------
// Dates in the household timezone
// ---------------------------------------------------------------------------
export interface ZonedClock {
  /** Local `YYYY-MM-DD`. */
  date: string;
  /** Local hour, 0..23. */
  hour: number;
  /** Local weekday, 0 = Sunday … 6 = Saturday. */
  weekday: number;
}

const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The local date/hour/weekday for an instant, in an IANA timezone. */
export function zonedClock(timezone: string, now: Date = new Date()): ZonedClock {
  const tz = normalizeTimezone(timezone);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(now);
  let year = '';
  let month = '';
  let day = '';
  let hour = '0';
  let weekday = 1;
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'hour') hour = part.value;
    else if (part.type === 'weekday') weekday = WEEKDAY_INDEX[part.value] ?? 1;
  }
  return { date: `${year}-${month}-${day}`, hour: Number(hour) % 24, weekday };
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Add (possibly negative) days to a `YYYY-MM-DD` string. */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y as number, (m as number) - 1, (d as number) + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// ---------------------------------------------------------------------------
// Digest assembly
// ---------------------------------------------------------------------------
export interface DigestTask extends DigestTaskLine {
  id: number;
  priority: string;
  dueDate: string | null;
  overdueDays: number | null;
}

export interface DigestWeekly {
  completedCount: number;
  completed: DigestTask[];
  addedCount: number;
}

export interface DigestContent {
  cadence: DigestCadence;
  today: string;
  timezone: string;
  approachingDays: number;
  overdue: DigestTask[];
  dueToday: DigestTask[];
  approaching: DigestTask[];
  starredMyDay: DigestTask[];
  weekly: DigestWeekly | null;
}

/**
 * Every incomplete task `userId` may see, with its container title, already
 * filtered by the inner visibility predicate and the deleted/archived/private
 * container subquery. This is the one place the privacy boundary is applied.
 */
async function fetchVisibleTasks(
  db: SqliteFacade,
  userId: string,
  completed: boolean,
): Promise<Record<string, unknown>[]> {
  const res = await db.execute({
    sql: `SELECT t.id, t.title, t.due_date, t.priority, t.starred, t.my_day_date,
                 t.visibility, t.owner_user_id, t.assigned_to_user_id, t.completed_at, t.created_at,
                 COALESCE(l.title, p.title) AS container_title
          FROM tasks t
          LEFT JOIN lists l ON l.id = t.list_id AND (l.visibility = 'family' OR l.owner_user_id = ?)
          LEFT JOIN projects p ON p.id = t.project_id AND (p.visibility = 'family' OR p.owner_user_id = ?)
          WHERE t.completed = ?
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
    args: [userId, userId, completed ? 1 : 0, userId, userId, userId, userId],
  });
  return res.rows as Record<string, unknown>[];
}

function inScope(row: Record<string, unknown>, userId: string, scope: NotificationScope): boolean {
  if (scope === 'family') return String(row.visibility) === 'family';
  if (scope === 'assigned') return String(row.assigned_to_user_id ?? '') === userId;
  if (scope === 'assigned_or_private') {
    return String(row.owner_user_id) === userId || String(row.assigned_to_user_id ?? '') === userId;
  }
  return true;
}

function toDigestTask(row: Record<string, unknown>, today: string): DigestTask {
  const dueDate = row.due_date == null ? null : String(row.due_date);
  return {
    id: Number(row.id),
    title: String(row.title),
    containerTitle: row.container_title == null ? null : String(row.container_title),
    priority: String(row.priority ?? 'normal'),
    dueDate,
    overdueDays: dueDate ? Math.max(0, daysBetween(dueDate, today)) : null,
  };
}

export interface BuildDigestOptions {
  cadence: DigestCadence;
  today: string;
  timezone: string;
}

/**
 * Bucket the recipient's visible tasks into the digest sections. Pure with
 * respect to the DB read: given the same rows, `today` and preferences it is
 * deterministic, which is what the tests assert.
 */
export async function buildDigest(
  db: SqliteFacade,
  userId: string,
  prefs: NotificationPreferences,
  options: BuildDigestOptions,
): Promise<DigestContent> {
  const { cadence, today, timezone } = options;
  const approachingEnd = shiftDate(today, prefs.approachingDays);

  const overdue: DigestTask[] = [];
  const dueToday: DigestTask[] = [];
  const approaching: DigestTask[] = [];
  const starredMyDay: DigestTask[] = [];
  const bucketed = new Set<number>();
  let addedInWindow = 0;
  const windowStart = shiftDate(today, -(WEEKLY_WINDOW_DAYS - 1));

  const openRows = (await fetchVisibleTasks(db, userId, false)).filter((row) =>
    inScope(row, userId, prefs.scope),
  );
  for (const row of openRows) {
    const task = toDigestTask(row, today);
    const due = task.dueDate;
    if (due && due < today) {
      overdue.push(task);
      bucketed.add(task.id);
    } else if (due && due === today) {
      dueToday.push(task);
      bucketed.add(task.id);
    } else if (due && due <= approachingEnd) {
      approaching.push(task);
      bucketed.add(task.id);
    }
    const createdAt = row.created_at == null ? '' : String(row.created_at);
    if (createdAt.slice(0, 10) >= windowStart) addedInWindow++;
  }

  // My Day / Starred is a catch-all: anything pinned that is not already in a
  // due bucket above, so the same task never appears twice.
  for (const row of openRows) {
    const task = toDigestTask(row, today);
    if (bucketed.has(task.id)) continue;
    if (Number(row.starred) === 1 || row.my_day_date != null) starredMyDay.push(task);
  }

  let weekly: DigestWeekly | null = null;
  if (cadence === 'weekly' && prefs.includeWeeklySummary) {
    const completedTasks: DigestTask[] = [];
    for (const row of await fetchVisibleTasks(db, userId, true)) {
      if (!inScope(row, userId, prefs.scope)) continue;
      const completedAt = row.completed_at == null ? '' : String(row.completed_at);
      if (completedAt.slice(0, 10) < windowStart) continue;
      completedTasks.push(toDigestTask(row, today));
    }
    completedTasks.sort((a, b) => String(b.dueDate ?? '').localeCompare(String(a.dueDate ?? '')));
    weekly = {
      completedCount: completedTasks.length,
      completed: completedTasks.slice(0, MAX_WEEKLY_COMPLETIONS),
      addedCount: addedInWindow,
    };
  }

  return {
    cadence,
    today,
    timezone,
    approachingDays: prefs.approachingDays,
    overdue: prefs.includeOverdue ? overdue : [],
    dueToday: prefs.includeApproaching ? dueToday : [],
    approaching: prefs.includeApproaching ? approaching : [],
    starredMyDay: prefs.includeStarredMyDay ? starredMyDay.slice(0, MAX_STARRED_MY_DAY) : [],
    weekly,
  };
}

/** Whether the digest has anything worth sending. */
export function digestHasContent(content: DigestContent): boolean {
  return (
    content.overdue.length +
      content.dueToday.length +
      content.approaching.length +
      content.starredMyDay.length +
      (content.weekly ? content.weekly.completedCount + content.weekly.addedCount : 0) >
    0
  );
}

/** A one-line summary used by the API and the sweep log. */
export function digestCounts(content: DigestContent): {
  overdue: number;
  dueToday: number;
  approaching: number;
  starredMyDay: number;
} {
  return {
    overdue: content.overdue.length,
    dueToday: content.dueToday.length,
    approaching: content.approaching.length,
    starredMyDay: content.starredMyDay.length,
  };
}

// ---------------------------------------------------------------------------
// Unsubscribe tokens
// ---------------------------------------------------------------------------
export const UNSUBSCRIBE_PURPOSE = 'notification_unsubscribe';

/** A long-lived, purpose-scoped token so a digest footer can opt out without a login. */
export function signUnsubscribeToken(familyId: string, userId: string): string {
  return jwt.sign({ familyId, userId, purpose: UNSUBSCRIBE_PURPOSE }, jwtSecret(), { expiresIn: '365d' });
}

/** Verify an unsubscribe token. Returns null for anything expired, malformed, or for another purpose. */
export function verifyUnsubscribeToken(token: string): { familyId: string; userId: string } | null {
  try {
    const payload = jwt.verify(token, jwtSecret()) as jwt.JwtPayload;
    if (payload.purpose !== UNSUBSCRIBE_PURPOSE) return null;
    if (!payload.familyId || !payload.userId) return null;
    return { familyId: String(payload.familyId), userId: String(payload.userId) };
  } catch {
    return null;
  }
}

/** Turn both digests off for a user. Idempotent. */
export async function unsubscribeFromDigests(db: SqliteFacade, userId: string): Promise<void> {
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO notification_preferences (user_id, daily_enabled, weekly_enabled, created_at, updated_at)
          VALUES (?, 0, 0, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET daily_enabled = 0, weekly_enabled = 0, updated_at = excluded.updated_at`,
    args: [userId, now, now],
  });
}

// ---------------------------------------------------------------------------
// Rendering + sending
// ---------------------------------------------------------------------------
async function recipient(
  db: SqliteFacade,
  userId: string,
): Promise<{ email: string; firstName: string | null } | null> {
  const res = await db.execute({
    sql: 'SELECT email, first_name FROM users WHERE id = ? LIMIT 1',
    args: [userId],
  });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row?.email) return null;
  return { email: String(row.email), firstName: row.first_name == null ? null : String(row.first_name) };
}

function renderFor(
  content: DigestContent,
  familyId: string,
  userId: string,
  firstName: string | null,
) {
  const token = signUnsubscribeToken(familyId, userId);
  return renderTaskDigestEmail({
    cadence: content.cadence,
    firstName,
    timezone: content.timezone,
    today: content.today,
    overdue: content.overdue,
    dueToday: content.dueToday,
    approaching: content.approaching,
    approachingDays: content.approachingDays,
    starredMyDay: content.starredMyDay,
    weekly: content.weekly,
    openUrl: `${baseUrl()}/`,
    manageUrl: `${baseUrl()}/settings#notifications`,
    unsubscribeUrl: `${baseUrl()}/api/notifications/unsubscribe/${token}`,
  });
}

/**
 * Build and send one digest to the recipient's own address. Returns the content
 * counts so a caller (the test endpoint) can report them. Throws if SMTP is
 * unconfigured or the account has no email.
 */
export async function sendDigest(
  db: SqliteFacade,
  familyId: string,
  userId: string,
  prefs: NotificationPreferences,
  options: BuildDigestOptions,
  settings?: AppSettings,
): Promise<DigestContent> {
  const s = settings ?? (await getAppSettings());
  if (!smtpConfigured(s)) throw new Error('SMTP is not configured');
  const to = await recipient(db, userId);
  if (!to) throw new Error('No email address for this account');
  const content = await buildDigest(db, userId, prefs, options);
  await sendMail(s, to.email, renderFor(content, familyId, userId, to.firstName));
  return content;
}

// ---------------------------------------------------------------------------
// Background sweep
// ---------------------------------------------------------------------------
export const DEFAULT_NOTIFICATION_SWEEP_INTERVAL_MINUTES = 15;

/** The configured sweep interval, in minutes. 0 disables the sweep. */
export function notificationSweepIntervalMinutes(): number {
  const raw = process.env.NOTIFICATION_SWEEP_INTERVAL_MINUTES;
  if (raw === undefined || raw.trim() === '') return DEFAULT_NOTIFICATION_SWEEP_INTERVAL_MINUTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_NOTIFICATION_SWEEP_INTERVAL_MINUTES;
  if (n === 0) return 0;
  return Math.max(1, Math.trunc(n));
}

export interface SweepResult {
  families: number;
  sent: number;
  skipped: number;
  failed: number;
}

/**
 * The function the sweep uses to deliver one digest. Defaults to `sendDigest`
 * (which talks to SMTP); tests inject a recorder so scheduling and idempotency
 * can be asserted without a mail server.
 */
export type DigestSender = typeof sendDigest;

interface SweepOptions {
  now?: Date;
  settings?: AppSettings;
  sender?: DigestSender;
}

async function markSent(
  db: SqliteFacade,
  userId: string,
  cadence: DigestCadence,
  date: string,
  error: string | null,
): Promise<void> {
  const now = new Date().toISOString();
  const column = cadence === 'daily' ? 'last_daily_sent_date' : 'last_weekly_sent_date';
  await db.execute({
    sql: `UPDATE notification_preferences
            SET ${column} = ?, last_sent_at = ?, last_error = ?, updated_at = ?
          WHERE user_id = ?`,
    args: [date, now, error, now, userId],
  });
}

async function recordError(db: SqliteFacade, userId: string, message: string): Promise<void> {
  try {
    const now = new Date().toISOString();
    await db.execute({
      sql: `INSERT INTO notification_preferences (user_id, last_error, created_at, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET last_error = excluded.last_error, updated_at = excluded.updated_at`,
      args: [userId, message, now, now],
    });
  } catch {
    // last_error is observability, not correctness.
  }
}

/**
 * Send every digest that is due right now, across active families. Idempotent
 * per local date via `last_daily_sent_date` / `last_weekly_sent_date`. Mirrors
 * `syncAllFamilies`: iterate the registry, open each family namespace, and act.
 */
export async function sendDueNotificationDigests(options: SweepOptions = {}): Promise<SweepResult> {
  const result: SweepResult = { families: 0, sent: 0, skipped: 0, failed: 0 };
  const settings = options.settings ?? (await getAppSettings());
  if (!smtpConfigured(settings)) return result;

  const registry = await ensureRegistry();
  const families = await registry.execute({
    sql: "SELECT family_id FROM families WHERE status = 'active'",
    args: [],
  });
  const now = options.now ?? new Date();
  const sender = options.sender ?? sendDigest;

  for (const familyRow of families.rows as Array<{ family_id: string }>) {
    const familyId = String(familyRow.family_id);
    let db: SqliteFacade;
    try {
      db = getFamilyClient(familyId);
    } catch (error) {
      log.warn('notification sweep skipped an unavailable family', {
        event: 'notification_sweep_skipped',
        familyId,
        err: error,
      });
      continue;
    }
    result.families++;

    const timezone = await getHouseholdTimezone(db);
    const clock = zonedClock(timezone, now);

    const prefsRes = await db.execute({
      sql: 'SELECT * FROM notification_preferences WHERE daily_enabled = 1 OR weekly_enabled = 1',
      args: [],
    });

    for (const row of prefsRes.rows as Record<string, unknown>[]) {
      const userId = String(row.user_id);
      const prefs = preferencesFromRow(userId, row);

      const due: DigestCadence[] = [];
      if (prefs.dailyEnabled && clock.hour >= prefs.deliveryHour && prefs.lastDailySentDate !== clock.date) {
        due.push('daily');
      }
      if (
        prefs.weeklyEnabled &&
        clock.weekday === prefs.weeklyDay &&
        clock.hour >= prefs.deliveryHour &&
        prefs.lastWeeklySentDate !== clock.date
      ) {
        due.push('weekly');
      }

      for (const cadence of due) {
        try {
          const content = await buildDigest(db, userId, prefs, {
            cadence,
            today: clock.date,
            timezone,
          });
          if (prefs.skipWhenEmpty && !digestHasContent(content)) {
            result.skipped++;
            continue;
          }
          await sender(db, familyId, userId, prefs, { cadence, today: clock.date, timezone }, settings);
          await markSent(db, userId, cadence, clock.date, null);
          result.sent++;
        } catch (error) {
          result.failed++;
          const message = String((error as { message?: string })?.message ?? error).slice(0, 300);
          await recordError(db, userId, message);
          log.warn('notification digest failed', {
            event: 'notification_digest_failed',
            familyId,
            userId,
            cadence,
            err: error,
          });
        }
      }
    }
  }

  return result;
}
