// src/calendars.test.ts
// Calendar sync (Phase 1): migrations, outbound ICS + public feed, SSRF
// hardening, inbound ICS parsing, privacy/redaction, the unified range, export
// round-trip, and the MCP read tools.
//
// The two invariants this suite protects:
//   1. A member never sees another member's `private` feed, and a `busy_only`
//      feed's titles/locations/descriptions are replaced with "Busy"/null.
//   2. A feed URL is a bearer secret returned only to its owner — through the
//      feeds route, the events route, or a family export.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from './server';
import { ensureRegistry, getFamilyClient } from './namespaces';
import { runMigrations } from './db-core';
import { FAMILY_MIGRATIONS, REGISTRY_MIGRATIONS } from './migrations';
import {
  CalendarFetchError,
  fetchCalendarFeed,
  isPrivateIp,
  setCalendarFetchForTests,
  validateCalendarUrl,
} from './calendar-fetch';
import { IcsParseError, parseIcsEvents, serializeTasksToIcs } from './calendar-ics';
import { syncAllFamilies } from './calendar-sync';
import ICAL from 'ical.js';

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
interface ApiResult {
  status: number;
  body: any;
  text: string;
  headers: Headers;
}

async function req(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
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
    /* leave as text */
  }
  return { status: res.status, body, text, headers: res.headers };
}

interface Account {
  token: string;
  userId: string;
  email: string;
  familyId: string;
}

async function register(email: string, firstName: string, lastName: string): Promise<ApiResult> {
  return req('POST', '/api/v1/auth/register', {
    body: { email, password: 'TestPass123!', firstName, lastName },
  });
}

// ---------------------------------------------------------------------------
// Injectable transports so no test touches the network.
// ---------------------------------------------------------------------------
type Handler = (url: string, init?: RequestInit) => Promise<Response>;
let fetchHandler: Handler = async () => new Response('', { status: 200 });
const fetchCalls: string[] = [];

async function publicDns(hostname: string) {
  if (hostname === 'private.example.com') return [{ address: '10.1.2.3', family: 4 }];
  return [{ address: '93.184.216.34', family: 4 }];
}

beforeAll(() => {
  setCalendarFetchForTests({
    fetchImpl: (input, init) => {
      const url = String(input);
      fetchCalls.push(url);
      return fetchHandler(url, init);
    },
    dnsLookup: publicDns,
  });
});

afterAll(() => setCalendarFetchForTests(null));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const DAY_MS = 86_400_000;

/**
 * A YYYYMMDD stamp `offsetDays` from now. The fixture dates are relative to the
 * current day so the events always fall inside the parser's rolling window
 * (`now - 30d .. now + 180d`); a hard-coded date would silently fall out of the
 * window as the suite ages.
 */
function icsDate(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * DAY_MS);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
}

const SYNC_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Test//EN',
  'BEGIN:VEVENT',
  'UID:sync-1',
  `DTSTAMP:${icsDate(0)}T000000Z`,
  `DTSTART:${icsDate(3)}T140000Z`,
  `DTEND:${icsDate(3)}T150000Z`,
  'SUMMARY:Team Sync',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:sync-2',
  `DTSTAMP:${icsDate(0)}T000000Z`,
  `DTSTART;VALUE=DATE:${icsDate(4)}`,
  `DTEND;VALUE=DATE:${icsDate(5)}`,
  'SUMMARY:All Day',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

function ics(lines: string[]): string {
  return lines.join('\r\n');
}

// ---------------------------------------------------------------------------
// Accounts + content
// ---------------------------------------------------------------------------
const A = {} as Account;
const B = {} as Account;
const C = {} as Account;
const D = {} as Account;
const created: Record<string, any> = {};

async function seedFeed(
  db: any,
  opts: { owner: string; name: string; shareMode: string; url?: string; color?: string | null; enabled?: boolean },
): Promise<number> {
  const now = new Date().toISOString();
  const res = await db.execute({
    sql: `INSERT INTO calendar_feeds
            (owner_user_id, name, url, color, share_mode, enabled, consecutive_errors, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    args: [
      opts.owner,
      opts.name,
      opts.url ?? `https://seed.example.com/${opts.name}.ics`,
      opts.color ?? null,
      opts.shareMode,
      opts.enabled === false ? 0 : 1,
      now,
      now,
    ],
  });
  return Number(res.lastInsertRowid);
}

async function seedEvent(
  db: any,
  feedId: number,
  opts: {
    uid: string;
    title: string;
    startDate: string;
    endDate?: string;
    location?: string | null;
    description?: string | null;
    busy?: boolean;
    allDay?: boolean;
  },
): Promise<void> {
  const start = opts.startDate;
  const end = opts.endDate ?? opts.startDate;
  await db.execute({
    sql: `INSERT INTO calendar_events
            (feed_id, uid, title, location, description, starts_at, ends_at, start_date, end_date, all_day, status, busy)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?)`,
    args: [
      feedId,
      opts.uid,
      opts.title,
      opts.location ?? null,
      opts.description ?? null,
      `${start}T09:00:00.000Z`,
      `${end}T10:00:00.000Z`,
      start,
      end,
      opts.allDay ? 1 : 0,
      opts.busy === false ? 0 : 1,
    ],
  });
}

/**
 * Poll a feed row until `predicate` is satisfied (or the timeout elapses), so a
 * test can assert the eventual outcome of a fire-and-forget sync.
 */
async function waitForFeed(
  db: any,
  feedId: number,
  predicate: (row: Record<string, any>) => boolean,
  timeoutMs = 5000,
): Promise<Record<string, any> | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = (
      await db.execute({
        sql: 'SELECT last_synced_at, last_error, consecutive_errors, etag, url FROM calendar_feeds WHERE id = ?',
        args: [feedId],
      })
    ).rows[0] as Record<string, any> | undefined;
    if (row && predicate(row)) return row;
    if (Date.now() > deadline) return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('calendar sync backend', () => {
  beforeAll(async () => {
    const regA = await register('cal-owner@example.com', 'Olivia', 'Owner');
    expect(regA.status).toBe(200);
    A.token = regA.body.token;
    A.userId = regA.body.user.id;
    A.email = regA.body.user.email;
    A.familyId = (await req('GET', '/api/v1/auth/me', { token: A.token })).body.family.id;

    const regB = await register('cal-member@example.com', 'Miles', 'Member');
    expect(regB.status).toBe(200);
    B.token = regB.body.token;
    B.userId = regB.body.user.id;
    B.email = regB.body.user.email;

    const invite = await req('POST', '/api/v1/families/invitations', {
      token: A.token,
      body: { email: B.email },
    });
    expect(invite.status).toBe(201);
    const join = await req('POST', '/api/v1/families/join', {
      token: B.token,
      body: { familyId: A.familyId, token: invite.body.invitation.token },
    });
    expect(join.status).toBe(200);
    B.token = join.body.token;
    B.familyId = join.body.familyId;

    // A third account with its own family, for the scheduler tests.
    const regC = await register('cal-solo@example.com', 'Cass', 'Solo');
    C.token = regC.body.token;
    C.userId = regC.body.user.id;
    C.familyId = (await req('GET', '/api/v1/auth/me', { token: C.token })).body.family.id;

    // A fourth account with its own family, so the slow-fetch test does not
    // disturb the feed sets the privacy/export tests assert on.
    const regD = await register('cal-slow@example.com', 'Dana', 'Slow');
    D.token = regD.body.token;
    D.userId = regD.body.user.id;
    D.familyId = (await req('GET', '/api/v1/auth/me', { token: D.token })).body.family.id;

    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Family Calendar Tasks', visibility: 'family' },
    });
    created.familyListId = list.body.list.id;
    const privList = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Secret Calendar Tasks', visibility: 'private' },
    });
    created.privateListId = privList.body.list.id;

    const famTask = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Family Picnic', listId: created.familyListId, dueDate: '2026-06-10' },
    });
    created.familyTaskId = famTask.body.task.id;

    const privTask = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Secret Appointment', listId: created.privateListId, dueDate: '2026-06-11' },
    });
    created.privateTaskId = privTask.body.task.id;

    const assigned = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: {
        title: 'Assigned Errand',
        listId: created.familyListId,
        dueDate: '2026-06-12',
        assignedToUserId: A.userId,
      },
    });
    created.assignedTaskId = assigned.body.task.id;

    const done = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Done Chore', listId: created.familyListId, dueDate: '2026-06-13' },
    });
    created.doneTaskId = done.body.task.id;
    await req('PATCH', `/api/v1/tasks/${created.doneTaskId}`, { token: A.token, body: { completed: true } });

    // B's own private task — must never leak into A's outbound feed.
    const bList = await req('POST', '/api/v1/lists', {
      token: B.token,
      body: { title: 'B Shared', visibility: 'family' },
    });
    created.bListId = bList.body.list.id;
    const bPriv = await req('POST', '/api/v1/tasks', {
      token: B.token,
      body: { title: 'Miles Private Event', listId: created.bListId, dueDate: '2026-06-14', visibility: 'private' },
    });
    created.bPrivateTaskId = bPriv.body.task.id;
  });

  // ── Migrations ────────────────────────────────────────────────────────────
  describe('migrations', () => {
    it('applies registry v4 and family v6 and is idempotent', async () => {
      const registry = await ensureRegistry();
      const rv = (await registry.execute({ sql: 'PRAGMA user_version' })).rows[0] as any;
      expect(Number(rv.user_version)).toBeGreaterThanOrEqual(4);
      const tokens = (
        await registry.execute({
          sql: "SELECT name FROM sqlite_master WHERE type='table' AND name='calendar_tokens'",
        })
      ).rows;
      expect(tokens).toHaveLength(1);

      const db = getFamilyClient(A.familyId);
      const fv = (await db.execute({ sql: 'PRAGMA user_version' })).rows[0] as any;
      expect(Number(fv.user_version)).toBeGreaterThanOrEqual(6);

      const householdCols = (await db.execute({ sql: 'PRAGMA table_info(households)' })).rows.map((r: any) =>
        String(r.name),
      );
      expect(householdCols).toContain('timezone');
      const timezoneRow = (await db.execute({ sql: 'SELECT timezone FROM households WHERE id = 1' })).rows[0] as any;
      expect(timezoneRow.timezone).toBe('UTC');

      for (const table of ['calendar_feeds', 'calendar_events']) {
        const found = (
          await db.execute({
            sql: "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
            args: [table],
          })
        ).rows;
        expect(found, table).toHaveLength(1);
      }

      // Re-running both migration sets must not throw.
      expect(() => runMigrations(db.raw, FAMILY_MIGRATIONS)).not.toThrow();
      expect(() => runMigrations(registry.raw, REGISTRY_MIGRATIONS)).not.toThrow();
    });

    it('indexes calendar feeds, events, and tokens', async () => {
      const registry = await ensureRegistry();
      const db = getFamilyClient(A.familyId);
      const indexNames = async (client: any, sql: string) =>
        (await client.execute({ sql })).rows.map((r: any) => String(r.name));
      expect(await indexNames(db, "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='calendar_feeds'"))
        .toEqual(expect.arrayContaining(['idx_calendar_feeds_owner', 'idx_calendar_feeds_share']));
      expect(await indexNames(db, "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='calendar_events'"))
        .toEqual(expect.arrayContaining(['idx_calendar_events_feed', 'idx_calendar_events_dates']));
      expect(await indexNames(registry, "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='calendar_tokens'"))
        .toEqual(expect.arrayContaining(['idx_calendar_tokens_family', 'idx_calendar_tokens_user']));
    });
  });

  // ── Outbound tokens + public feed ─────────────────────────────────────────
  describe('outbound ICS feed', () => {
    it('mints a prefixed token, stores only its hash, and lists it', async () => {
      const res = await req('POST', '/api/v1/calendars/tokens', {
        token: A.token,
        body: { name: 'my calendar', scope: 'all' },
      });
      expect(res.status).toBe(201);
      expect(res.body.token.startsWith('cl_cal_')).toBe(true);
      expect(res.body.feedUrl).toContain('/api/cal/');
      expect(res.body.calendarToken.scope).toBe('all');

      const registry = await ensureRegistry();
      const row = (
        await registry.execute({
          sql: 'SELECT token_hash, family_id, user_id, scope FROM calendar_tokens WHERE id = ?',
          args: [res.body.calendarToken.id],
        })
      ).rows[0] as any;
      expect(row.family_id).toBe(A.familyId);
      expect(row.user_id).toBe(A.userId);
      expect(String(row.token_hash)).toMatch(/^[0-9a-f]{64}$/);
      expect(String(row.token_hash)).not.toBe(res.body.token);

      const list = await req('GET', '/api/v1/calendars/tokens', { token: A.token });
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).not.toContain('token_hash');
      expect(JSON.stringify(list.body)).not.toContain(res.body.token);
      expect((list.body.tokens as any[]).some((t) => t.id === res.body.calendarToken.id)).toBe(true);
    });

    it('serves an RFC 5545 VCALENDAR for an all-scope token', async () => {
      const tokenRes = await req('POST', '/api/v1/calendars/tokens', {
        token: A.token,
        body: { name: 'all', scope: 'all' },
      });
      const token = tokenRes.body.token;

      const res = await req('GET', `/api/cal/${token}.ics`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/calendar');
      expect(res.headers.get('content-type')).toContain('charset=utf-8');
      expect(res.headers.get('cache-control')).toBe('private, max-age=300');
      expect(res.body.startsWith('BEGIN:VCALENDAR')).toBe(true);
      expect(res.body).toContain('PRODID:-//CribList//Tasks Calendar//EN');
      expect(res.body).toContain(`UID:task-${created.familyTaskId}@criblist`);
      expect(res.body).toContain('DTSTART;VALUE=DATE:20260610');
      expect(res.body).toContain('DTEND;VALUE=DATE:20260611');
      expect(res.body).toContain('TRANSP:TRANSPARENT');
      expect(res.body.endsWith('END:VCALENDAR\r\n')).toBe(true);
      // The `.ics` suffix is optional.
      const bare = await req('GET', `/api/cal/${token}`);
      expect(bare.status).toBe(200);
      expect(bare.body).toContain('BEGIN:VCALENDAR');

      // The all-scope feed includes A's own private task but never B's.
      expect(res.body).toContain('Secret Appointment');
      expect(res.body).not.toContain('Miles Private Event');
      // Open tasks only: the completed task is absent.
      expect(res.body).not.toContain('Done Chore');
    });

    it('honours scope=family, scope=assigned, and includeCompleted', async () => {
      const fam = await req('POST', '/api/v1/calendars/tokens', {
        token: A.token,
        body: { scope: 'family' },
      });
      const famIcs = await req('GET', `/api/cal/${fam.body.token}.ics`);
      expect(famIcs.body).toContain('Family Picnic');
      expect(famIcs.body).not.toContain('Secret Appointment');

      const assigned = await req('POST', '/api/v1/calendars/tokens', {
        token: A.token,
        body: { scope: 'assigned' },
      });
      const assignedIcs = await req('GET', `/api/cal/${assigned.body.token}.ics`);
      expect(assignedIcs.body).toContain('Assigned Errand');
      expect(assignedIcs.body).not.toContain('Family Picnic');

      const completed = await req('POST', '/api/v1/calendars/tokens', {
        token: A.token,
        body: { scope: 'all', includeCompleted: true },
      });
      const completedIcs = await req('GET', `/api/cal/${completed.body.token}.ics`);
      expect(completedIcs.body).toContain('Done Chore');
      expect(completedIcs.body).toContain('STATUS:COMPLETED');
      expect(completedIcs.body).toContain('SUMMARY:✓ Done Chore');
    });

    it('returns 404 for an invalid or revoked token', async () => {
      const bad = await req('GET', '/api/cal/cl_cal_not-a-real-token.ics');
      expect(bad.status).toBe(404);

      const made = await req('POST', '/api/v1/calendars/tokens', { token: A.token, body: {} });
      const token = made.body.token;
      expect((await req('GET', `/api/cal/${token}.ics`)).status).toBe(200);

      const del = await req('DELETE', `/api/v1/calendars/tokens/${made.body.calendarToken.id}`, {
        token: A.token,
      });
      expect(del.status).toBe(200);
      expect((await req('GET', `/api/cal/${token}.ics`)).status).toBe(404);
    });
  });

  // ── SSRF hardening ────────────────────────────────────────────────────────
  describe('ssrf hardening', () => {
    it('classifies private, loopback, link-local, CGNAT and mapped addresses', () => {
      for (const ip of [
        '127.0.0.1',
        '10.0.0.1',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '100.127.255.255',
        '0.0.0.0',
        '::1',
        'fc00::1',
        'fd12:3456::1',
        'fe80::1',
        '::ffff:127.0.0.1',
        '::ffff:10.0.0.1',
      ]) {
        expect(isPrivateIp(ip), ip).toBe(true);
      }
      for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700::1111']) {
        expect(isPrivateIp(ip), ip).toBe(false);
      }
    });

    it('normalises webcal:// and blocks http://, localhost, and private IPs', async () => {
      const normalized = await validateCalendarUrl('webcal://cal.example.com/x.ics', { dnsLookup: publicDns });
      expect(normalized.startsWith('https://')).toBe(true);

      await expect(
        validateCalendarUrl('http://cal.example.com/x.ics', { dnsLookup: publicDns }),
      ).rejects.toBeInstanceOf(CalendarFetchError);

      await expect(
        validateCalendarUrl('ftp://cal.example.com/x.ics', { dnsLookup: publicDns }),
      ).rejects.toBeInstanceOf(CalendarFetchError);

      await expect(
        validateCalendarUrl('https://user:pass@cal.example.com/x.ics', { dnsLookup: publicDns }),
      ).rejects.toBeInstanceOf(CalendarFetchError);

      const localDns = async () => [{ address: '127.0.0.1', family: 4 }];
      await expect(
        validateCalendarUrl('https://localhost/x.ics', { dnsLookup: localDns }),
      ).rejects.toMatchObject({ code: 'private_address' });

      for (const url of [
        'https://10.0.0.1/x.ics',
        'https://169.254.169.254/latest/meta-data',
        'https://[::1]/x.ics',
        'https://[::ffff:127.0.0.1]/x.ics',
      ]) {
        await expect(validateCalendarUrl(url), url).rejects.toMatchObject({ code: 'private_address' });
      }
    });

    it('honours the CALENDAR_ALLOW_* env overrides', async () => {
      const priorHttp = process.env.CALENDAR_ALLOW_INSECURE_HTTP;
      const priorPrivate = process.env.CALENDAR_ALLOW_PRIVATE_URLS;
      try {
        process.env.CALENDAR_ALLOW_INSECURE_HTTP = 'true';
        await expect(
          validateCalendarUrl('http://cal.example.com/x.ics', { dnsLookup: publicDns }),
        ).resolves.toBeTruthy();

        process.env.CALENDAR_ALLOW_PRIVATE_URLS = 'true';
        await expect(validateCalendarUrl('https://127.0.0.1/x.ics')).resolves.toBeTruthy();
      } finally {
        if (priorHttp === undefined) delete process.env.CALENDAR_ALLOW_INSECURE_HTTP;
        else process.env.CALENDAR_ALLOW_INSECURE_HTTP = priorHttp;
        if (priorPrivate === undefined) delete process.env.CALENDAR_ALLOW_PRIVATE_URLS;
        else process.env.CALENDAR_ALLOW_PRIVATE_URLS = priorPrivate;
      }
    });

    it('re-validates every redirect hop and rejects a redirect to a private address', async () => {
      let calls = 0;
      const impl = async (): Promise<Response> => {
        calls += 1;
        return new Response(null, { status: 302, headers: { location: 'https://10.0.0.1/evil.ics' } });
      };
      await expect(
        fetchCalendarFeed('https://public.example.com/x.ics', { fetchImpl: impl, dnsLookup: publicDns }),
      ).rejects.toMatchObject({ code: 'private_address' });
      expect(calls).toBe(1);
    });

    it('follows redirects and returns the body, etag and final URL', async () => {
      const impl = async (url: string): Promise<Response> =>
        String(url).includes('start.example.com')
          ? new Response(null, { status: 301, headers: { location: 'https://end.example.com/x.ics' } })
          : new Response(SYNC_ICS, { status: 200, headers: { etag: '"abc"' } });
      const result = await fetchCalendarFeed('https://start.example.com/x.ics', {
        fetchImpl: impl,
        dnsLookup: publicDns,
      });
      expect(result.body).toContain('BEGIN:VCALENDAR');
      expect(result.etag).toBe('"abc"');
      expect(result.finalUrl).toBe('https://end.example.com/x.ics');
    });

    it('handles a clean 304 and enforces the size cap', async () => {
      const notModified = await fetchCalendarFeed('https://cal.example.com/x.ics', {
        fetchImpl: async () => new Response(null, { status: 304 }),
        dnsLookup: publicDns,
        etag: '"v1"',
      });
      expect(notModified.notModified).toBe(true);
      expect(notModified.body).toBeNull();

      await expect(
        fetchCalendarFeed('https://cal.example.com/x.ics', {
          fetchImpl: async () => new Response('x'.repeat(50), { status: 200 }),
          dnsLookup: publicDns,
          maxBytes: 10,
        }),
      ).rejects.toMatchObject({ code: 'too_large' });
    });

    it('aborts a slow request on the timeout', async () => {
      const impl = (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      await expect(
        fetchCalendarFeed('https://cal.example.com/x.ics', {
          fetchImpl: impl as any,
          dnsLookup: publicDns,
          timeoutMs: 20,
        }),
      ).rejects.toMatchObject({ code: 'timeout' });
    });

    it('turns common HTTP statuses into actionable messages', async () => {
      const get = (status: number) =>
        fetchCalendarFeed('https://cal.example.com/x.ics', {
          fetchImpl: async () => new Response(null, { status }),
          dnsLookup: publicDns,
        });
      await expect(get(403)).rejects.toThrow(/shared publicly/i);
      await expect(get(404)).rejects.toThrow(/not found/i);
      await expect(get(500)).rejects.toThrow(/problem/i);
    });
  });

  // ── Inbound parsing ───────────────────────────────────────────────────────
  describe('inbound ICS parsing', () => {
    const now = new Date('2026-06-15T12:00:00Z');

    it('parses a single timed event to UTC instants and local dates', () => {
      const events = parseIcsEvents(
        ics([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//Test//EN',
          'BEGIN:VEVENT',
          'UID:timed-1',
          'DTSTAMP:20260101T000000Z',
          'DTSTART:20260610T140000Z',
          'DTEND:20260610T150000Z',
          'SUMMARY:Dentist',
          'LOCATION:123 Main St',
          'DESCRIPTION:Checkup',
          'END:VEVENT',
          'END:VCALENDAR',
        ]),
        { timezone: 'America/Toronto', now },
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        uid: 'timed-1',
        title: 'Dentist',
        location: '123 Main St',
        description: 'Checkup',
        startsAt: '2026-06-10T14:00:00.000Z',
        endsAt: '2026-06-10T15:00:00.000Z',
        startDate: '2026-06-10',
        endDate: '2026-06-10',
        allDay: false,
        busy: true,
      });
    });

    it('keeps all-day dates without a timezone shift and applies the exclusive DTEND', () => {
      const single = parseIcsEvents(
        ics([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:allday-1',
          'DTSTART;VALUE=DATE:20260610',
          'DTEND;VALUE=DATE:20260611',
          'SUMMARY:Single Day',
          'END:VEVENT',
          'END:VCALENDAR',
        ]),
        { timezone: 'America/Toronto', now },
      );
      expect(single).toHaveLength(1);
      expect(single[0]).toMatchObject({ allDay: true, startDate: '2026-06-10', endDate: '2026-06-10' });

      const multi = parseIcsEvents(
        ics([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:allday-2',
          'DTSTART;VALUE=DATE:20260610',
          'DTEND;VALUE=DATE:20260613',
          'SUMMARY:Camp',
          'END:VEVENT',
          'END:VCALENDAR',
        ]),
        { timezone: 'America/Toronto', now },
      );
      expect(multi[0]).toMatchObject({ startDate: '2026-06-10', endDate: '2026-06-12' });

      const noEnd = parseIcsEvents(
        ics([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:allday-3',
          'DTSTART;VALUE=DATE:20260610',
          'SUMMARY:No End',
          'END:VEVENT',
          'END:VCALENDAR',
        ]),
        { timezone: 'America/Toronto', now },
      );
      expect(noEnd[0]).toMatchObject({ startDate: '2026-06-10', endDate: '2026-06-10' });
    });

    it('expands an RRULE with EXDATE', () => {
      const events = parseIcsEvents(
        ics([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:rrule-1',
          'DTSTAMP:20260101T000000Z',
          'DTSTART:20260601T090000Z',
          'DTEND:20260601T100000Z',
          'RRULE:FREQ=DAILY;COUNT=5',
          'EXDATE:20260603T090000Z',
          'SUMMARY:Standup',
          'END:VEVENT',
          'END:VCALENDAR',
        ]),
        { timezone: 'UTC', now },
      );
      const dates = events.map((e) => e.startDate).sort();
      expect(dates).toEqual(['2026-06-01', '2026-06-02', '2026-06-04', '2026-06-05']);
    });

    it('resolves a VTIMEZONE definition and cleans up the global service', () => {
      const events = parseIcsEvents(
        ics([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VTIMEZONE',
          'TZID:Custom/Zone',
          'BEGIN:STANDARD',
          'DTSTART:19700101T000000',
          'TZOFFSETFROM:+0200',
          'TZOFFSETTO:+0200',
          'TZNAME:CST',
          'END:STANDARD',
          'END:VTIMEZONE',
          'BEGIN:VEVENT',
          'UID:tz-1',
          'DTSTAMP:20260101T000000Z',
          'DTSTART;TZID=Custom/Zone:20260610T100000',
          'DTEND;TZID=Custom/Zone:20260610T110000',
          'SUMMARY:Zone Event',
          'END:VEVENT',
          'END:VCALENDAR',
        ]),
        { timezone: 'UTC', now },
      );
      expect(events).toHaveLength(1);
      expect(events[0]!.startsAt).toBe('2026-06-10T08:00:00.000Z');
      // The registered VTIMEZONE must not leak into later parses.
      expect(ICAL.TimezoneService.has('Custom/Zone')).toBe(false);
    });

    it('maps TRANSP:TRANSPARENT to busy=false and skips STATUS:CANCELLED', () => {
      const events = parseIcsEvents(
        ics([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:transp-1',
          'DTSTAMP:20260101T000000Z',
          'DTSTART:20260610T140000Z',
          'DTEND:20260610T150000Z',
          'TRANSP:TRANSPARENT',
          'SUMMARY:Free Block',
          'END:VEVENT',
          'BEGIN:VEVENT',
          'UID:cancel-1',
          'DTSTAMP:20260101T000000Z',
          'DTSTART:20260611T140000Z',
          'DTEND:20260611T150000Z',
          'STATUS:CANCELLED',
          'SUMMARY:Cancelled',
          'END:VEVENT',
          'END:VCALENDAR',
        ]),
        { timezone: 'UTC', now },
      );
      expect(events).toHaveLength(1);
      expect(events[0]!.busy).toBe(false);
      expect(events.some((e) => e.title === 'Cancelled')).toBe(false);
    });

    it('caps the number of expanded occurrences', () => {
      const events = parseIcsEvents(
        ics([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:cap-1',
          'DTSTAMP:20260101T000000Z',
          'DTSTART:20260601T090000Z',
          'DTEND:20260601T100000Z',
          'RRULE:FREQ=DAILY;COUNT=50',
          'SUMMARY:Daily',
          'END:VEVENT',
          'END:VCALENDAR',
        ]),
        { timezone: 'UTC', now, maxEvents: 3 },
      );
      expect(events).toHaveLength(3);
    });

    it('drops a one-off event outside the rolling window but keeps one inside', () => {
      const events = parseIcsEvents(
        ics([
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:past-1',
          'DTSTAMP:20260101T000000Z',
          'DTSTART:20200101T140000Z',
          'DTEND:20200101T150000Z',
          'SUMMARY:Ancient History',
          'END:VEVENT',
          'BEGIN:VEVENT',
          'UID:far-1',
          'DTSTAMP:20260101T000000Z',
          'DTSTART:20350101T140000Z',
          'DTEND:20350101T150000Z',
          'SUMMARY:Far Future',
          'END:VEVENT',
          'BEGIN:VEVENT',
          'UID:in-1',
          'DTSTAMP:20260101T000000Z',
          'DTSTART:20260610T140000Z',
          'DTEND:20260610T150000Z',
          'SUMMARY:Today-ish',
          'END:VEVENT',
          'END:VCALENDAR',
        ]),
        { timezone: 'UTC', now },
      );
      expect(events.map((e) => e.uid)).toEqual(['in-1']);
    });

    it('rejects an HTML page with a specific message', () => {
      expect(() =>
        parseIcsEvents('<!doctype html><html><head><title>Calendar</title></head></html>', {
          timezone: 'UTC',
          now,
        }),
      ).toThrow(IcsParseError);
      expect(() =>
        parseIcsEvents('<!doctype html><html></html>', { timezone: 'UTC', now }),
      ).toThrow(/web page/);
    });

    it('rejects a non-ICS body with a specific message', () => {
      expect(() => parseIcsEvents('hello, not a calendar', { timezone: 'UTC', now })).toThrow(
        /not an ICS calendar feed/,
      );
    });
  });

  // ── Outbound serialiser ───────────────────────────────────────────────────
  describe('outbound serialiser', () => {
    it('produces escaped, folded, CRLF-terminated all-day events', () => {
      const icsText = serializeTasksToIcs(
        [
          {
            id: 7,
            title: 'Buy milk, eggs; bread',
            notes: 'Line1\nLine2',
            dueDate: '2026-06-10',
            priority: 'high',
            visibility: 'family',
            completed: false,
            containerTitle: 'Groceries',
            updatedAt: '2026-06-01T00:00:00Z',
          },
        ],
        { calendarName: 'CribList — Home', now: new Date('2026-06-01T00:00:00Z') },
      );
      expect(icsText).toContain('BEGIN:VCALENDAR');
      expect(icsText).toContain('PRODID:-//CribList//Tasks Calendar//EN');
      expect(icsText).toContain('UID:task-7@criblist');
      expect(icsText).toContain('DTSTART;VALUE=DATE:20260610');
      expect(icsText).toContain('DTEND;VALUE=DATE:20260611');
      expect(icsText).toContain('SUMMARY:Buy milk\\, eggs\\; bread (Groceries)');
      expect(icsText).toContain('DESCRIPTION:Priority: High\\nList: Groceries\\nVisibility: Family');
      expect(icsText).toContain('Line1');
      expect(icsText).toContain('STATUS:CONFIRMED');
      expect(icsText).toContain('TRANSP:TRANSPARENT');
      expect(icsText.endsWith('END:VCALENDAR\r\n')).toBe(true);
      expect(/[^\r]\n/.test(icsText)).toBe(false);
    });

    it('marks completed tasks and folds every physical line to 75 octets', () => {
      const icsText = serializeTasksToIcs(
        [{ id: 1, title: 'x'.repeat(120), dueDate: '2026-06-10', completed: true }],
        { calendarName: 'C' },
      );
      expect(icsText).toContain('STATUS:COMPLETED');
      expect(icsText).toContain('SUMMARY:✓ ');
      for (const line of icsText.split('\r\n')) {
        expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
      }
    });
  });

  // ── Feed sync ─────────────────────────────────────────────────────────────
  describe('feed sync', () => {
    it('creates a feed, returns at once, and caches parsed events in the background', async () => {
      fetchHandler = async () => new Response(SYNC_ICS, { status: 200, headers: { etag: '"v1"' } });
      const res = await req('POST', '/api/v1/calendars/feeds', {
        token: A.token,
        body: { name: 'Work', url: 'https://cal.example.com/work.ics', shareMode: 'busy_only' },
      });
      // The response returns before the sync completes; the feed is created.
      expect(res.status).toBe(201);
      expect(res.body.sync.pending).toBe(true);
      expect(res.body.feed.url).toBe('https://cal.example.com/work.ics');
      created.workFeedId = res.body.feed.id;

      const db = getFamilyClient(A.familyId);
      const feed = await waitForFeed(db, created.workFeedId, (r) => Boolean(r.last_synced_at));
      expect(feed?.etag).toBe('"v1"');
      expect(feed?.last_error ?? null).toBeNull();

      const rows = await db.execute({
        sql: 'SELECT COUNT(*) AS n FROM calendar_events WHERE feed_id = ?',
        args: [created.workFeedId],
      });
      expect(Number((rows.rows[0] as any).n)).toBe(2);
    });

    it('keeps cached rows on a 304 and resets error state on success', async () => {
      const db = getFamilyClient(A.familyId);
      // Give the row a stale error so the reset is observable.
      await db.execute({
        sql: "UPDATE calendar_feeds SET last_error = 'stale', consecutive_errors = 3 WHERE id = ?",
        args: [created.workFeedId],
      });

      fetchHandler = async () => new Response(null, { status: 304 });
      const res = await req('POST', `/api/v1/calendars/feeds/${created.workFeedId}/sync`, { token: A.token });
      expect(res.status).toBe(200);
      expect(res.body.sync.pending).toBe(true);

      const feed = await waitForFeed(
        db,
        created.workFeedId,
        (r) => r.last_error === null && Number(r.consecutive_errors) === 0,
      );
      expect(feed?.last_error ?? null).toBeNull();
      expect(Number(feed?.consecutive_errors)).toBe(0);
      // The cached events from the initial sync are untouched.
      const rows = await db.execute({
        sql: 'SELECT COUNT(*) AS n FROM calendar_events WHERE feed_id = ?',
        args: [created.workFeedId],
      });
      expect(Number((rows.rows[0] as any).n)).toBe(2);
    });

    it('records a sanitised error and increments consecutive_errors on failure', async () => {
      const db = getFamilyClient(A.familyId);
      fetchHandler = async () => {
        throw new Error('network down');
      };
      const res = await req('POST', `/api/v1/calendars/feeds/${created.workFeedId}/sync`, { token: A.token });
      expect(res.status).toBe(200);
      expect(res.body.sync.pending).toBe(true);

      const feed = await waitForFeed(db, created.workFeedId, (r) => Number(r.consecutive_errors) >= 1);
      expect(feed?.last_error).toBeTruthy();
      // The sanitised message never leaks the feed's host.
      expect(String(feed?.last_error)).not.toContain('cal.example.com');
      // The stored URL is untouched even though the error is recorded.
      expect(feed?.url).toBe('https://cal.example.com/work.ics');
    });

    it('returns immediately on a slow fetch and still syncs in the background', async () => {
      fetchHandler = async () =>
        new Promise<Response>((resolve) =>
          setTimeout(() => resolve(new Response(SYNC_ICS, { status: 200 })), 150),
        );
      const started = Date.now();
      const res = await req('POST', '/api/v1/calendars/feeds', {
        token: D.token,
        body: { name: 'Slow', url: 'https://cal.example.com/slow.ics' },
      });
      expect(res.status).toBe(201);
      expect(res.body.sync.pending).toBe(true);
      expect(res.body.feed).toBeTruthy();
      // The response returned well before the slow fetch completed.
      expect(Date.now() - started).toBeLessThan(120);

      // The background sync still finishes and caches its events.
      const db = getFamilyClient(D.familyId);
      await waitForFeed(db, res.body.feed.id, (r) => Boolean(r.last_synced_at));
      const rows = await db.execute({
        sql: 'SELECT COUNT(*) AS n FROM calendar_events WHERE feed_id = ?',
        args: [res.body.feed.id],
      });
      expect(Number((rows.rows[0] as any).n)).toBe(2);
    });

    it('enforces the per-user feed cap', async () => {
      fetchHandler = async () => new Response(SYNC_ICS, { status: 200 });
      for (let i = 0; i < 9; i++) {
        const res = await req('POST', '/api/v1/calendars/feeds', {
          token: A.token,
          body: { name: `Extra ${i}`, url: `https://cal.example.com/extra-${i}.ics` },
        });
        expect(res.status).toBe(201);
      }
      const over = await req('POST', '/api/v1/calendars/feeds', {
        token: A.token,
        body: { name: 'Too many', url: 'https://cal.example.com/over.ics' },
      });
      expect(over.status).toBe(400);
    });

    it('skips a feed inside its backoff window during a scheduled sweep', async () => {
      // C has a single feed, put into deep backoff.
      fetchHandler = async () => new Response(SYNC_ICS, { status: 200 });
      const createdFeed = await req('POST', '/api/v1/calendars/feeds', {
        token: C.token,
        body: { name: 'Solo', url: 'https://cal.example.com/solo.ics' },
      });
      expect(createdFeed.status).toBe(201);
      const soloFeedId = createdFeed.body.feed.id;

      const db = getFamilyClient(C.familyId);
      // Let the fire-and-forget first sync settle before forcing backoff state,
      // so it cannot overwrite consecutive_errors after we set it.
      await waitForFeed(db, soloFeedId, (r) => Boolean(r.last_synced_at));
      await db.execute({
        sql: 'UPDATE calendar_feeds SET consecutive_errors = 4, updated_at = ? WHERE id = ?',
        args: [new Date().toISOString(), soloFeedId],
      });

      fetchCalls.length = 0;
      const result = await syncAllFamilies({ now: new Date() });
      expect(result.families).toBeGreaterThanOrEqual(1);
      expect(fetchCalls.some((u) => u.includes('solo.ics'))).toBe(false);
    });
  });

  // ── Privacy & redaction ───────────────────────────────────────────────────
  describe('share_mode privacy and redaction', () => {
    it('hides a private feed, redacts busy_only, and never leaks a non-owner URL', async () => {
      const db = getFamilyClient(A.familyId);
      const privateFeed = await seedFeed(db, { owner: A.userId, name: 'Private Feed', shareMode: 'private' });
      const busyFeed = await seedFeed(db, { owner: A.userId, name: 'Busy Feed', shareMode: 'busy_only', color: 'accent' });
      const familyFeed = await seedFeed(db, { owner: A.userId, name: 'Family Feed', shareMode: 'family' });
      created.privateFeedId = privateFeed;
      created.busyFeedId = busyFeed;
      created.familyFeedId = familyFeed;

      await seedEvent(db, privateFeed, {
        uid: 'p1',
        title: 'Private Therapy',
        location: 'Clinic',
        description: 'Weekly therapy',
        startDate: '2026-06-10',
      });
      await seedEvent(db, busyFeed, {
        uid: 'b1',
        title: 'Work Standup',
        location: 'HQ',
        description: 'Daily standup',
        startDate: '2026-06-10',
      });
      await seedEvent(db, familyFeed, {
        uid: 'f1',
        title: 'Soccer Practice',
        location: 'The Park',
        description: 'Bring the ball',
        startDate: '2026-06-10',
      });

      // Owner sees everything, with URLs.
      const owner = await req('GET', '/api/v1/calendars/events?from=2026-06-01&to=2026-06-30', {
        token: A.token,
      });
      expect(owner.status).toBe(200);
      expect(owner.body.feeds.map((f: any) => f.id)).toEqual(
        expect.arrayContaining([privateFeed, busyFeed, familyFeed]),
      );
      const ownerPrivateFeed = owner.body.feeds.find((f: any) => f.id === privateFeed);
      expect(ownerPrivateFeed.url).toBeTruthy();
      const ownerBusyEvent = owner.body.events.find((e: any) => e.uid === 'b1');
      expect(ownerBusyEvent).toMatchObject({
        title: 'Work Standup',
        location: 'HQ',
        description: 'Daily standup',
        redacted: false,
      });

      // A non-owner never sees the private feed; busy_only is redacted.
      const member = await req('GET', '/api/v1/calendars/events?from=2026-06-01&to=2026-06-30', {
        token: B.token,
      });
      expect(member.status).toBe(200);
      const memberFeedIds = member.body.feeds.map((f: any) => f.id);
      expect(memberFeedIds).not.toContain(privateFeed);
      expect(memberFeedIds).toEqual(expect.arrayContaining([busyFeed, familyFeed]));
      expect(member.body.feeds.every((f: any) => f.url === null)).toBe(true);

      expect(member.body.events.some((e: any) => e.uid === 'p1')).toBe(false);
      const redacted = member.body.events.find((e: any) => e.uid === 'b1');
      expect(redacted).toMatchObject({
        title: 'Busy',
        location: null,
        description: null,
        redacted: true,
        busy: true,
      });
      const full = member.body.events.find((e: any) => e.uid === 'f1');
      expect(full).toMatchObject({ title: 'Soccer Practice', redacted: false });
    });

    it('forbids a non-owner from patching or deleting a feed', async () => {
      const patch = await req('PATCH', `/api/v1/calendars/feeds/${created.busyFeedId}`, {
        token: B.token,
        body: { name: 'hijacked' },
      });
      expect(patch.status).toBe(403);

      const del = await req('DELETE', `/api/v1/calendars/feeds/${created.busyFeedId}`, { token: B.token });
      expect(del.status).toBe(403);

      // The owner can, and the edit is reflected.
      const owned = await req('PATCH', `/api/v1/calendars/feeds/${created.busyFeedId}`, {
        token: A.token,
        body: { shareMode: 'family' },
      });
      expect(owned.status).toBe(200);
      expect(owned.body.feed.shareMode).toBe('family');
    });

    it('rejects an SSRF-unsafe feed URL at creation', async () => {
      const res = await req('POST', '/api/v1/calendars/feeds', {
        token: C.token,
        body: { name: 'Evil', url: 'https://169.254.169.254/latest/meta-data' },
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('not allowed');
    });
  });

  // ── Unified range ─────────────────────────────────────────────────────────
  describe('unified range', () => {
    it('returns feeds, privacy-filtered events, due tasks, and per-day availability', async () => {
      const res = await req('GET', '/api/v1/calendars/events?from=2026-06-01&to=2026-06-30', {
        token: A.token,
      });
      expect(res.status).toBe(200);
      expect(res.body.from).toBe('2026-06-01');
      expect(res.body.to).toBe('2026-06-30');
      expect(res.body.timezone).toBe('UTC');
      expect(Array.isArray(res.body.feeds)).toBe(true);
      expect(Array.isArray(res.body.events)).toBe(true);

      const taskIds = res.body.tasks.map((t: any) => t.id);
      expect(taskIds).toContain(created.familyTaskId);
      expect(taskIds).toContain(created.privateTaskId);
      expect(taskIds).not.toContain(created.bPrivateTaskId);

      const day = res.body.availability['2026-06-10'];
      expect(day).toBeTruthy();
      expect(day.eventCount).toBeGreaterThanOrEqual(1);
      expect(day.taskCount).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(day.busyMembers)).toBe(true);
      // A transparent event does not count toward busy.
      const transparent = res.body.events.find((e: any) => e.uid === 'transp-seed');
      if (transparent) expect(day.busyCount).toBeLessThan(day.eventCount);
    });

    it('defaults to the current month and rejects an over-long range', async () => {
      const res = await req('GET', '/api/v1/calendars/events', { token: A.token });
      expect(res.status).toBe(200);
      expect(res.body.from).toMatch(/^\d{4}-\d{2}-01$/);
      expect(res.body.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      const tooLong = await req('GET', '/api/v1/calendars/events?from=2026-01-01&to=2026-12-31', {
        token: A.token,
      });
      expect(tooLong.status).toBe(400);

      const bad = await req('GET', '/api/v1/calendars/events?from=nope&to=2026-06-30', { token: A.token });
      expect(bad.status).toBe(400);
    });
  });

  // ── Timezone setting ──────────────────────────────────────────────────────
  describe('household timezone', () => {
    it('validates and persists the timezone, exposing it on bootstrap', async () => {
      const bad = await req('PATCH', '/api/v1/calendars/settings', {
        token: A.token,
        body: { timezone: 'Not/AZone' },
      });
      expect(bad.status).toBe(400);

      const ok = await req('PATCH', '/api/v1/calendars/settings', {
        token: A.token,
        body: { timezone: 'America/Toronto' },
      });
      expect(ok.status).toBe(200);
      expect(ok.body.timezone).toBe('America/Toronto');

      const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
      expect(boot.body.family.timezone).toBe('America/Toronto');
    });
  });

  // ── Export / restore ──────────────────────────────────────────────────────
  describe('family export and restore', () => {
    it('exports feeds with URL only for the owner and round-trips them', async () => {
      const owner = await req('GET', `/api/v1/families/${A.familyId}/export`, { token: A.token });
      expect(owner.status).toBe(200);
      expect(owner.body.family.timezone).toBe('America/Toronto');
      expect(Array.isArray(owner.body.calendarFeeds)).toBe(true);
      const own = owner.body.calendarFeeds.find((f: any) => f.id === created.busyFeedId);
      expect(own.url).toBeTruthy();
      expect(owner.body.calendarFeeds.some((f: any) => f.id === created.privateFeedId)).toBe(true);

      const member = await req('GET', `/api/v1/families/${A.familyId}/export`, { token: B.token });
      expect(member.status).toBe(200);
      expect(member.body.scope).toBe('visible');
      // Private feed is absent; shared feeds have their URL stripped.
      expect(member.body.calendarFeeds.some((f: any) => f.id === created.privateFeedId)).toBe(false);
      expect(member.body.calendarFeeds.length).toBeGreaterThan(0);
      expect(member.body.calendarFeeds.every((f: any) => f.url === null)).toBe(true);

      // Restore re-inserts feeds and clears the cached events.
      const snapshot = owner.body;
      const restore = await req('POST', `/api/v1/families/${A.familyId}/restore`, {
        token: A.token,
        body: snapshot,
      });
      expect(restore.status).toBe(200);
      expect(restore.body.restored.calendarFeeds).toBe(snapshot.calendarFeeds.filter((f: any) => f.url).length);

      const db = getFamilyClient(A.familyId);
      const events = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM calendar_events', args: [] });
      expect(Number((events.rows[0] as any).n)).toBe(0);
      const feeds = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM calendar_feeds', args: [] });
      expect(Number((feeds.rows[0] as any).n)).toBeGreaterThan(0);
      const tz = (await db.execute({ sql: 'SELECT timezone FROM households WHERE id = 1' })).rows[0] as any;
      expect(tz.timezone).toBe('America/Toronto');
    });
  });

  // ── MCP read tools ────────────────────────────────────────────────────────
  describe('mcp calendar tools', () => {
    const PROTOCOL_VERSION = '2025-06-18';

    async function mintToken(scopes: Array<'read' | 'write'> = ['read', 'write'], allowPrivate = true) {
      const res = await req('POST', '/api/v1/mcp/tokens', {
        token: A.token,
        body: { scopes, allowPrivate },
      });
      expect(res.status).toBe(201);
      return res.body.token as string;
    }

    async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
      const res = await app.fetch(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'MCP-Protocol-Version': PROTOCOL_VERSION,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        }),
      );
      const body = JSON.parse(await res.text());
      return body.result.structuredContent;
    }

    it('advertises and serves list_calendar_feeds and list_calendar_events', async () => {
      const token = await mintToken();
      const list = await app.fetch(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'MCP-Protocol-Version': PROTOCOL_VERSION,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }),
      );
      const names = (JSON.parse(await list.text()).result.tools as Array<{ name: string }>).map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(['list_calendar_feeds', 'list_calendar_events']));

      const feeds = await callTool(token, 'list_calendar_feeds');
      expect(Array.isArray(feeds.feeds)).toBe(true);
      expect(feeds.timezone).toBe('America/Toronto');

      const events = await callTool(token, 'list_calendar_events', { from: '2026-06-01', to: '2026-06-30' });
      expect(Array.isArray(events.events)).toBe(true);
      expect(Array.isArray(events.tasks)).toBe(true);
      expect(events.availability['2026-06-10']).toBeTruthy();
    });

    it('hides private calendars and their events from a family-only token', async () => {
      const token = await mintToken(['read'], false);
      const feeds = await callTool(token, 'list_calendar_feeds');
      expect(feeds.feeds.every((f: any) => f.shareMode !== 'private')).toBe(true);
      expect(feeds.feeds.some((f: any) => f.id === created.privateFeedId)).toBe(false);

      const events = await callTool(token, 'list_calendar_events', { from: '2026-06-01', to: '2026-06-30' });
      expect(events.events.some((e: any) => e.uid === 'p1')).toBe(false);
      expect(events.feeds.some((f: any) => f.shareMode === 'private')).toBe(false);
    });
  });
});
