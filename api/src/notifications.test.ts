// src/notifications.test.ts
// End-to-end coverage of daily & weekly email digests:
//
//   1. Preference read/update through the authenticated API, with validation.
//   2. Strict privacy isolation: a member's private tasks never enter another
//      member's digest.
//   3. Bucketing (overdue / due today / approaching / My Day & Starred) with
//      deduplication, and the scope filter.
//   4. Scheduler idempotency (`last_*_sent_date`) and `skip_when_empty`.
//   5. One-click unsubscribe token verification and opt-out.
//   6. The renderer escapes attacker-controlled titles.
import { describe, it, expect, beforeAll } from 'vitest';
import app from './server';
import { getFamilyClient } from './namespaces';
import type { AppSettings } from './mail';
import { renderTaskDigestEmail } from './mail-templates';
import {
  buildDigest,
  defaultNotificationPreferences,
  getNotificationPreferences,
  sendDueNotificationDigests,
  signUnsubscribeToken,
  updateNotificationPreferences,
  verifyUnsubscribeToken,
  zonedClock,
  type DigestSender,
  type DigestContent,
  type NotificationPreferences,
} from './notifications';

interface ApiResult {
  status: number;
  body: any;
  text: string;
}

async function req(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  const res = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // leave as text
  }
  return { status: res.status, body, text };
}

interface Account {
  token: string;
  userId: string;
  email: string;
  familyId: string;
}

async function registerAndJoin(owner: Account, email: string, first: string): Promise<Account> {
  const reg = await req('POST', '/api/v1/auth/register', {
    body: { email, password: 'TestPass123!', firstName: first, lastName: 'Tester' },
  });
  expect(reg.status).toBe(200);
  const account: Account = {
    token: reg.body.token,
    userId: reg.body.user.id,
    email: reg.body.user.email,
    familyId: '',
  };
  const me = await req('GET', '/api/v1/auth/me', { token: account.token });
  account.familyId = me.body.family.id;

  const invite = await req('POST', '/api/v1/families/invitations', {
    token: owner.token,
    body: { email: account.email },
  });
  expect(invite.status).toBe(201);
  const join = await req('POST', '/api/v1/families/join', {
    token: account.token,
    body: { familyId: owner.familyId, token: invite.body.invitation.token },
  });
  expect(join.status).toBe(200);
  account.token = join.body.token;
  account.familyId = join.body.familyId;
  return account;
}

const TODAY = '2026-06-15';
const A = {} as Account;
const B = {} as Account;
const C = {} as Account;

const fakeSettings = {
  id: 1,
  signup_enabled: 1,
  email_verification: 0,
  smtp_host: 'smtp.test',
  smtp_port: 25,
  smtp_user: null,
  smtp_pass: null,
  smtp_from: null,
} as AppSettings;

let db: ReturnType<typeof getFamilyClient>;
let taskSeq = 0;

async function addTask(opts: {
  title: string;
  ownerUserId: string;
  listId?: number | null;
  visibility?: 'family' | 'private';
  dueDate?: string | null;
  starred?: boolean;
  myDayDate?: string | null;
  assignedToUserId?: string | null;
  priority?: string;
  completed?: boolean;
  completedAt?: string | null;
  createdAt?: string | null;
}): Promise<number> {
  taskSeq += 1;
  const now = '2026-06-15T00:00:00.000Z';
  const res = await db.execute({
    sql: `INSERT INTO tasks
            (list_id, title, visibility, owner_user_id, assigned_to_user_id, priority, starred,
             my_day_date, due_date, labels_json, completed, completed_at, position, created_at, updated_at,
             custom_fields_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, '{}')`,
    args: [
      opts.listId ?? null,
      opts.title,
      opts.visibility ?? 'family',
      opts.ownerUserId,
      opts.assignedToUserId ?? null,
      opts.priority ?? 'normal',
      opts.starred ? 1 : 0,
      opts.myDayDate ?? null,
      opts.dueDate ?? null,
      opts.completed ? 1 : 0,
      opts.completedAt ?? null,
      taskSeq,
      opts.createdAt ?? now,
      now,
    ],
  });
  return res.lastInsertRowid;
}

function titles(content: DigestContent): string[] {
  return [
    ...content.overdue,
    ...content.dueToday,
    ...content.approaching,
    ...content.starredMyDay,
  ].map((t) => t.title);
}

describe('daily & weekly email digests', () => {
  beforeAll(async () => {
    const regA = await req('POST', '/api/v1/auth/register', {
      body: { email: 'notify-owner@example.com', password: 'TestPass123!', firstName: 'Nora', lastName: 'Notify' },
    });
    expect(regA.status).toBe(200);
    A.token = regA.body.token;
    A.userId = regA.body.user.id;
    A.email = regA.body.user.email;
    A.familyId = (await req('GET', '/api/v1/auth/me', { token: A.token })).body.family.id;

    const joined = await registerAndJoin(A, 'notify-member@example.com', 'Milo');
    B.token = joined.token;
    B.userId = joined.userId;
    B.email = joined.email;
    B.familyId = joined.familyId;

    // A separate family with no tasks, for the skip-when-empty case.
    const regC = await req('POST', '/api/v1/auth/register', {
      body: { email: 'notify-quiet@example.com', password: 'TestPass123!', firstName: 'Quinn', lastName: 'Quiet' },
    });
    C.token = regC.body.token;
    C.userId = regC.body.user.id;
    C.familyId = (await req('GET', '/api/v1/auth/me', { token: C.token })).body.family.id;

    db = getFamilyClient(A.familyId);

    const familyList = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Family Chores', visibility: 'family' },
    });
    const familyListId = familyList.body.list.id;
    const privAList = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Nora Private', visibility: 'private' },
    });
    const privAListId = privAList.body.list.id;
    const privBList = await req('POST', '/api/v1/lists', {
      token: B.token,
      body: { title: 'Milo Private', visibility: 'private' },
    });
    const privBListId = privBList.body.list.id;

    await addTask({ title: 'A overdue family', ownerUserId: A.userId, listId: familyListId, dueDate: '2026-06-10' });
    await addTask({ title: 'A due today', ownerUserId: A.userId, listId: familyListId, dueDate: TODAY });
    await addTask({ title: 'A approaching', ownerUserId: A.userId, listId: familyListId, dueDate: '2026-06-17' });
    await addTask({ title: 'A far future', ownerUserId: A.userId, listId: familyListId, dueDate: '2026-06-30' });
    await addTask({ title: 'A starred', ownerUserId: A.userId, listId: familyListId, starred: true });
    await addTask({ title: 'A my day', ownerUserId: A.userId, listId: familyListId, myDayDate: TODAY });
    await addTask({
      title: 'A private overdue',
      ownerUserId: A.userId,
      listId: privAListId,
      visibility: 'private',
      dueDate: '2026-06-01',
    });
    await addTask({
      title: 'B private overdue',
      ownerUserId: B.userId,
      listId: privBListId,
      visibility: 'private',
      dueDate: '2026-06-02',
    });
    await addTask({ title: 'B family due today', ownerUserId: B.userId, listId: familyListId, dueDate: TODAY });
    await addTask({
      title: 'A completed recently',
      ownerUserId: A.userId,
      listId: familyListId,
      dueDate: '2026-06-12',
      completed: true,
      completedAt: '2026-06-13T10:00:00.000Z',
    });
    await addTask({
      title: 'A added recently',
      ownerUserId: A.userId,
      listId: familyListId,
      createdAt: '2026-06-14T10:00:00.000Z',
    });
    await addTask({
      title: 'A assigned to B',
      ownerUserId: A.userId,
      listId: familyListId,
      assignedToUserId: B.userId,
      dueDate: TODAY,
    });
    await addTask({
      title: 'B assigned to A',
      ownerUserId: B.userId,
      listId: familyListId,
      assignedToUserId: A.userId,
      dueDate: TODAY,
    });
  });

  // ── 1. Preferences API ───────────────────────────────────────────────────
  it('returns defaults, the household timezone, and SMTP state', async () => {
    const res = await req('GET', '/api/v1/notifications/preferences', { token: A.token });
    expect(res.status).toBe(200);
    expect(res.body.preferences.dailyEnabled).toBe(false);
    expect(res.body.preferences.weeklyEnabled).toBe(false);
    expect(res.body.preferences.deliveryHour).toBe(7);
    expect(res.body.preferences.weeklyDay).toBe(1);
    expect(res.body.preferences.scope).toBe('all');
    expect(res.body.preferences.approachingDays).toBe(3);
    expect(res.body.timezone).toBe('UTC');
    expect(res.body.smtpConfigured).toBe(false);
  });

  it('validates preference updates', async () => {
    expect((await req('PUT', '/api/v1/notifications/preferences', { token: A.token, body: { deliveryHour: 99 } })).status).toBe(400);
    expect((await req('PUT', '/api/v1/notifications/preferences', { token: A.token, body: { weeklyDay: 9 } })).status).toBe(400);
    expect((await req('PUT', '/api/v1/notifications/preferences', { token: A.token, body: { scope: 'nope' } })).status).toBe(400);
    expect((await req('PUT', '/api/v1/notifications/preferences', { token: A.token, body: { approachingDays: 5 } })).status).toBe(400);
  });

  it('saves a full preference update and merges a partial one', async () => {
    const saved = await req('PUT', '/api/v1/notifications/preferences', {
      token: A.token,
      body: {
        dailyEnabled: true,
        deliveryHour: 8,
        weeklyDay: 2,
        scope: 'assigned',
        approachingDays: 7,
        includeOverdue: false,
      },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.preferences.dailyEnabled).toBe(true);
    expect(saved.body.preferences.deliveryHour).toBe(8);
    expect(saved.body.preferences.weeklyDay).toBe(2);
    expect(saved.body.preferences.scope).toBe('assigned');
    expect(saved.body.preferences.approachingDays).toBe(7);
    expect(saved.body.preferences.includeOverdue).toBe(false);

    const partial = await req('PUT', '/api/v1/notifications/preferences', {
      token: A.token,
      body: { skipWhenEmpty: false },
    });
    expect(partial.body.preferences.skipWhenEmpty).toBe(false);
    // Untouched fields survive a partial save.
    expect(partial.body.preferences.scope).toBe('assigned');
    expect(partial.body.preferences.deliveryHour).toBe(8);
    expect(partial.body.preferences.dailyEnabled).toBe(true);
  });

  // ── 2. Privacy isolation ─────────────────────────────────────────────────
  it('never leaks one member’s private tasks into another member’s digest', async () => {
    const prefsA = defaultNotificationPreferences(A.userId);
    const contentA = await buildDigest(db, A.userId, prefsA, { cadence: 'daily', today: TODAY, timezone: 'UTC' });
    expect(titles(contentA)).toContain('A private overdue');
    expect(titles(contentA)).not.toContain('B private overdue');

    const prefsB = defaultNotificationPreferences(B.userId);
    const contentB = await buildDigest(db, B.userId, prefsB, { cadence: 'daily', today: TODAY, timezone: 'UTC' });
    expect(titles(contentB)).toContain('B private overdue');
    expect(titles(contentB)).not.toContain('A private overdue');
  });

  // ── 3. Bucketing, dedupe, and scope ──────────────────────────────────────
  it('buckets overdue, due today, approaching, and My Day & Starred', async () => {
    const prefs = defaultNotificationPreferences(A.userId);
    const content = await buildDigest(db, A.userId, prefs, { cadence: 'daily', today: TODAY, timezone: 'UTC' });

    expect(content.overdue.map((t) => t.title).sort()).toEqual(['A overdue family', 'A private overdue']);
    // 'A private overdue' is 14 days before TODAY.
    expect(content.overdue.find((t) => t.title === 'A private overdue')?.overdueDays).toBe(14);
    expect(content.dueToday.map((t) => t.title).sort()).toEqual([
      'A assigned to B',
      'A due today',
      'B assigned to A',
      'B family due today',
    ]);
    expect(content.approaching.map((t) => t.title)).toEqual(['A approaching']);
    expect(content.starredMyDay.map((t) => t.title).sort()).toEqual(['A my day', 'A starred']);
    // A far-future, non-starred task appears in no bucket.
    expect(titles(content)).not.toContain('A far future');
    // A due-dated task is never duplicated into the catch-all.
    expect(content.starredMyDay.map((t) => t.title)).not.toContain('A due today');
  });

  it('honors the include_* toggles', async () => {
    const prefs: NotificationPreferences = {
      ...defaultNotificationPreferences(A.userId),
      includeOverdue: false,
      includeApproaching: false,
      includeStarredMyDay: false,
    };
    const content = await buildDigest(db, A.userId, prefs, { cadence: 'daily', today: TODAY, timezone: 'UTC' });
    expect(content.overdue).toHaveLength(0);
    expect(content.dueToday).toHaveLength(0);
    expect(content.approaching).toHaveLength(0);
    expect(content.starredMyDay).toHaveLength(0);
  });

  it('applies each task scope', async () => {
    const base = defaultNotificationPreferences(A.userId);
    const asScope = async (scope: NotificationPreferences['scope']) =>
      buildDigest(db, A.userId, { ...base, scope }, { cadence: 'daily', today: TODAY, timezone: 'UTC' });

    const family = await asScope('family');
    expect(titles(family)).not.toContain('A private overdue');
    expect(family.overdue.map((t) => t.title)).toEqual(['A overdue family']);

    const assigned = await asScope('assigned');
    expect(titles(assigned).sort()).toEqual(['B assigned to A']);
    expect(assigned.dueToday.map((t) => t.title)).toEqual(['B assigned to A']);

    const assignedOrPrivate = await asScope('assigned_or_private');
    expect(titles(assignedOrPrivate)).toContain('A private overdue');
    expect(titles(assignedOrPrivate)).toContain('B assigned to A');
    expect(titles(assignedOrPrivate)).not.toContain('B family due today');
  });

  it('builds a weekly recap of completed and newly added tasks', async () => {
    const prefs = defaultNotificationPreferences(A.userId);
    const content = await buildDigest(db, A.userId, prefs, { cadence: 'weekly', today: TODAY, timezone: 'UTC' });
    expect(content.weekly).not.toBeNull();
    expect(content.weekly?.completedCount).toBe(1);
    expect(content.weekly?.completed.map((t) => t.title)).toEqual(['A completed recently']);
    expect(content.weekly?.addedCount).toBeGreaterThanOrEqual(1);
  });

  // ── 4. Scheduler idempotency and skip-when-empty ─────────────────────────
  it('sends each due digest at most once per local date', async () => {
    const now = new Date('2026-06-15T09:00:00Z');
    const weekday = zonedClock('UTC', now).weekday;
    await updateNotificationPreferences(db, A.userId, {
      dailyEnabled: true,
      weeklyEnabled: true,
      deliveryHour: 0,
      weeklyDay: weekday,
      scope: 'all',
      skipWhenEmpty: false,
    });

    const sent: Array<{ userId: string; cadence: string }> = [];
    const sender: DigestSender = async (d, familyId, userId, prefs, options) => {
      sent.push({ userId, cadence: options.cadence });
      return buildDigest(d, userId, prefs, options);
    };

    const first = await sendDueNotificationDigests({ now, settings: fakeSettings, sender });
    expect(first.sent).toBeGreaterThanOrEqual(2);
    expect(sent.filter((s) => s.userId === A.userId).map((s) => s.cadence).sort()).toEqual(['daily', 'weekly']);

    const afterFirst = await getNotificationPreferences(db, A.userId);
    expect(afterFirst.lastDailySentDate).toBe('2026-06-15');
    expect(afterFirst.lastWeeklySentDate).toBe('2026-06-15');
    expect(afterFirst.lastError).toBeNull();

    sent.length = 0;
    const second = await sendDueNotificationDigests({ now, settings: fakeSettings, sender });
    expect(sent.filter((s) => s.userId === A.userId)).toHaveLength(0);
    expect(second.sent).toBe(0);
  });

  it('skips an empty digest when skip_when_empty is on', async () => {
    await updateNotificationPreferences(db, A.userId, { dailyEnabled: false, weeklyEnabled: false });
    await updateNotificationPreferences(db, C.userId, {
      dailyEnabled: true,
      deliveryHour: 0,
      skipWhenEmpty: true,
      // C's starter workspace is not empty; turn every section off so the
      // digest is genuinely empty and only the skip behaviour is under test.
      includeOverdue: false,
      includeApproaching: false,
      includeStarredMyDay: false,
      includeWeeklySummary: false,
    });

    const now = new Date('2026-06-16T09:00:00Z');
    const sent: string[] = [];
    const sender: DigestSender = async (d, familyId, userId, prefs, options) => {
      sent.push(userId);
      return buildDigest(d, userId, prefs, options);
    };

    const result = await sendDueNotificationDigests({ now, settings: fakeSettings, sender });
    expect(sent).not.toContain(C.userId);
    expect(result.skipped).toBeGreaterThanOrEqual(1);
    const cPrefs = await getNotificationPreferences(db, C.userId);
    expect(cPrefs.lastDailySentDate).toBeNull();
  });

  // ── 5. One-click unsubscribe ─────────────────────────────────────────────
  it('unsubscribes from a signed token without a login', async () => {
    await updateNotificationPreferences(db, A.userId, { dailyEnabled: true, weeklyEnabled: true });
    const token = signUnsubscribeToken(A.familyId, A.userId);
    expect(verifyUnsubscribeToken(token)).toEqual({ familyId: A.familyId, userId: A.userId });

    const page = await req('GET', `/api/notifications/unsubscribe/${token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('unsubscribed');

    const prefs = await getNotificationPreferences(db, A.userId);
    expect(prefs.dailyEnabled).toBe(false);
    expect(prefs.weeklyEnabled).toBe(false);
  });

  it('rejects an invalid unsubscribe token', async () => {
    expect(verifyUnsubscribeToken('not-a-token')).toBeNull();
    const bad = await req('GET', '/api/notifications/unsubscribe/not-a-token');
    expect(bad.status).toBe(400);
    const json = await req('POST', '/api/notifications/unsubscribe/not-a-token', {
      headers: { Accept: 'application/json' },
    });
    expect(json.status).toBe(400);
    expect(json.body.error).toBeTruthy();
  });

  // ── 6. Renderer escaping ─────────────────────────────────────────────────
  it('escapes attacker-controlled task titles in the email HTML', () => {
    const email = renderTaskDigestEmail({
      cadence: 'daily',
      firstName: 'Nora',
      timezone: 'UTC',
      today: TODAY,
      overdue: [{ title: '<script>alert(1)</script>', containerTitle: 'X', dueDate: '2026-06-01', overdueDays: 14 }],
      dueToday: [],
      approaching: [],
      approachingDays: 3,
      starredMyDay: [],
      weekly: null,
      openUrl: 'https://example.com/',
      manageUrl: 'https://example.com/settings#notifications',
      unsubscribeUrl: 'https://example.com/api/notifications/unsubscribe/abc',
    });
    expect(email.html).not.toContain('<script>alert(1)</script>');
    expect(email.html).toContain('&lt;script&gt;');
    expect(email.subject).toContain('daily');
    expect(email.text).toContain('OVERDUE');
  });
});
