# Calendar Sync & Shared Family Calendar — Phase 1 Design

Status: design specification for Phase 1 (ICS-based calendar integration).
Companion to [`docs/architecture-and-ux-spec.md`](./architecture-and-ux-spec.md) and [`AGENTS.md`](../AGENTS.md).

---

## 1. Goals & Scope

Households frequently span multiple calendar ecosystems (for example, one partner on Hotmail / Outlook.com, another on Google Calendar, kids' school or sports schedules on iCloud or webcal feeds). Cross-sharing calendars manually across providers is fragile and forces an all-or-nothing choice with work calendars.

Phase 1 makes CribList **calendar-aware** using standard RFC 5545 **iCalendar (`.ics`)** feeds — requiring **zero provider OAuth apps, zero cloud console setup, and zero external services** — to solve three concrete user journeys:

1. **Sync tasks with due dates into external calendars (Outbound ICS):** Each member can generate a secret, revocable `.ics` subscription URL (`/api/cal/<token>.ics`) and subscribe in Google Calendar, Hotmail / Outlook.com, Apple Calendar, or any ICS client.
2. **See all family events on a single shared calendar view (Inbound ICS):** Each member connects one or more external `.ics` / `webcal://` URLs with explicit privacy controls (`private`, `busy_only`, or `family`). CribList caches expanded events inside the family's encrypted SQLite DB and renders them alongside due tasks in a unified **Calendar** view.
3. **Easily pick open dates without cross-sharing (Availability hints):** Both the **Calendar** view ("Find open days") and the due-date picker inside **`TaskForm.svelte` / `TaskSheet.svelte`** show household availability per day so anyone can pick a free date for a task or project without exposing private event titles or setting up cross-provider sharing.

### Explicitly out of scope for Phase 1 (deferred to Phase 2 if needed)

- Two-way sync / creating or editing external calendar events from CribList.
- Direct Google Calendar OAuth, Microsoft Graph OAuth, or CalDAV sync.
- Start/end times on CribList tasks (`tasks.due_date` remains date-only `YYYY-MM-DD`, rendered as all-day items).

---

## 2. Architecture Overview

```
External calendars                                  External calendar apps
(Google, Hotmail/Outlook,                           (Google, Hotmail/Outlook,
 Apple iCloud, school/sports)                        Apple, Thunderbird)
          │                                                    ▲
          │ HTTPS GET (periodic + manual,                      │ HTTPS GET
          │ SSRF-hardened, ETag/Last-Modified)                 │ /api/cal/<token>.ics
          ▼                                                    │
┌────────────────────────────────────────────────────────────────────────────┐
│  CribList API (Hono, :3010)                                                │
│                                                                            │
│  registry.db (SQLCipher)              db/<familyId>.db (SQLCipher)         │
│  └─ calendar_tokens                   ├─ households.timezone               │
│     (SHA-256 token_hash →             ├─ calendar_feeds (secret URLs       │
│      family_id, user_id, scope)       │  encrypted at rest)                │
│                                       └─ calendar_events (expanded cache)  │
└────────────────────────────────────────────────────────────────────────────┘
```

### Routing note (`/api/cal/:token.ics`)

The public ICS subscription endpoint is mounted at **`GET /api/cal/:token`** (and **`GET /api/cal/:token.ics`**) — **inside `/api/*`**, **outside `/api/v1/*`** JWT auth:

- `web/src/hooks.server.ts`, `web/vite.config.ts`, `deploy/kubernetes/preview/base/http-route.yaml`, and standard reverse-proxy configs already forward `/api/*` straight to the API container with zero deployment changes.
- `api/src/server.ts` only attaches the JWT guard to `/api/v1/*`, so `/api/cal/*` authenticates exclusively via the SHA-256-hashed `cl_cal_…` token in `registry.db` (matching `/mcp`).

---

## 3. Data Model & Migrations

### 3.1 Registry DB — Migration v4 (`registry-calendar-tokens`)

Added to `REGISTRY_MIGRATIONS` in `api/src/migrations.ts`. Lives in `registry.db` because an incoming `GET /api/cal/:token.ics` request must resolve `(family_id, user_id)` *before* any family SQLCipher file is opened.

```sql
CREATE TABLE IF NOT EXISTS calendar_tokens (
  id                TEXT PRIMARY KEY,
  family_id         TEXT NOT NULL REFERENCES families(family_id),
  user_id           TEXT NOT NULL,
  name              TEXT,
  token_hash        TEXT NOT NULL UNIQUE,
  token_prefix      TEXT NOT NULL,
  scope             TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'family', 'assigned')),
  include_completed INTEGER NOT NULL DEFAULT 0,
  last_used_at      TEXT,
  revoked_at        TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_calendar_tokens_family ON calendar_tokens(family_id);
CREATE INDEX IF NOT EXISTS idx_calendar_tokens_user ON calendar_tokens(family_id, user_id);
```

- **Token format:** `cl_cal_` + 32 random bytes base64url (256 bits of entropy). Only the SHA-256 hex digest is stored; plaintext is returned once on creation and never persisted or logged.
- **`scope`:**
  - `'all'`: every task visible to `user_id` (`visibility = 'family' OR owner_user_id = ?`) with a non-null `due_date`.
  - `'family'`: only `visibility = 'family'` tasks with a non-null `due_date`.
  - `'assigned'`: tasks visible to `user_id` AND `assigned_to_user_id = ?` with a non-null `due_date`.
- **`include_completed`:** `0` (default) exports open tasks only; `1` includes completed tasks prefixed with `✓ ` and `STATUS:COMPLETED`.

### 3.2 Family DB — Migration v6 (`family-calendars`)

Added to `FAMILY_MIGRATIONS` in `api/src/migrations.ts`, guarded with `run` + `pragma('table_info(households)')` for the `ALTER TABLE` column.

```sql
-- Guarded ALTER on households:
ALTER TABLE households ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';

-- Inbound external ICS subscriptions (URLs are bearer secrets, encrypted at rest by SQLCipher).
CREATE TABLE IF NOT EXISTS calendar_feeds (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id      TEXT NOT NULL,
  name               TEXT NOT NULL,
  url                TEXT NOT NULL,
  color              TEXT,
  share_mode         TEXT NOT NULL DEFAULT 'busy_only'
                     CHECK (share_mode IN ('private', 'busy_only', 'family')),
  enabled            INTEGER NOT NULL DEFAULT 1,
  etag               TEXT,
  last_modified      TEXT,
  last_synced_at     TEXT,
  last_error         TEXT,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calendar_feeds_owner ON calendar_feeds(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_calendar_feeds_share ON calendar_feeds(share_mode, owner_user_id);

-- Cached expanded occurrences for the rolling sync horizon (-30d .. +180d).
CREATE TABLE IF NOT EXISTS calendar_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  feed_id     INTEGER NOT NULL REFERENCES calendar_feeds(id) ON DELETE CASCADE,
  uid         TEXT NOT NULL,
  title       TEXT NOT NULL,
  location    TEXT,
  description TEXT,
  starts_at   TEXT NOT NULL,
  ends_at     TEXT NOT NULL,
  start_date  TEXT NOT NULL,
  end_date    TEXT NOT NULL,
  all_day     INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'confirmed',
  busy        INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_feed ON calendar_events(feed_id);
CREATE INDEX IF NOT EXISTS idx_calendar_events_dates ON calendar_events(start_date, end_date);
```

- `start_date` and `end_date` are inclusive `YYYY-MM-DD` strings computed in the household's `timezone` (for all-day ICS events whose RFC 5545 `DTEND` is exclusive, `end_date` is `DTEND - 1 day`, floored at `start_date`).
- Range overlap query is a simple indexed predicate: `WHERE e.start_date <= ? AND e.end_date >= ?`.

---

## 4. Privacy, Visibility & Security Invariants

### 4.1 Calendar Visibility & Redaction (Enforced in the API)

Every calendar read uses the authenticated JWT `userId`:

| `share_mode` | Owner (`feed.owner_user_id === userId`) | Other household members |
| --- | --- | --- |
| `private` | Sees feed (including `url`) + full event details | **Completely invisible** (feed, events, availability counts, and non-owner exports omit it) |
| `busy_only` | Sees feed (including `url`) + full event details (`redacted: false`) | Sees feed metadata with **`url: null`**; sees event times/dates + owner name/color with **`title: "Busy"`**, **`location: null`**, **`description: null`**, **`redacted: true`**. Original text never leaves the API. |
| `family` | Sees feed (including `url`) + full event details (`redacted: false`) | Sees feed metadata with **`url: null`**; sees full event details (`redacted: false`). |

- **Secret URL protection:** `calendar_feeds.url` is a private bearer URL. It is **only returned to `owner_user_id`**. Other household members always receive `url: null`. It is never logged (even on sync errors — log `feedId` and hostname/error message only, stripping query strings and path tokens).
- **Mutations:** Only `feed.owner_user_id` can `PATCH` or `DELETE` a feed (`403` for other household members). Any household member who can see a feed may trigger a manual refresh (`POST /api/v1/calendars/feeds/:id/sync` or `POST /api/v1/calendars/sync`).

### 4.2 SSRF Protection (`api/src/calendar-fetch.ts`)

Fetching user-supplied ICS URLs must defend against SSRF:

1. **Scheme:** Accept `https://` and `webcal://` (automatically normalized to `https://`). Reject `http://` and all other schemes unless `CALENDAR_ALLOW_INSECURE_HTTP=true`.
2. **DNS + IP validation:** Resolve hostnames with `dns.promises.lookup(hostname, { all: true })` before issuing the request. Block loopback, RFC 1918 private, link-local / cloud metadata (`169.254.0.0/16`), CGNAT (`100.64.0.0/10`), `0.0.0.0/8`, IPv6 `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 (`::ffff:...`) unless `CALENDAR_ALLOW_PRIVATE_URLS=true` (explicit opt-in for self-hosters running a LAN Nextcloud/Radicale server).
3. **Redirects:** Use `redirect: 'manual'` and follow up to 3 hops, re-running scheme + DNS/IP validation on every `Location` target.
4. **Limits:** 10-second request timeout, 5 MB maximum response body, max 10 feeds per user, max 2,000 expanded event occurrences per feed sync.

---

## 5. ICS Parsing, Sync & Export Mechanics

### 5.1 Inbound ICS Parsing (`api/src/calendar-ics.ts`)

Use **`ical.js`** (pure JS, zero transitive dependencies, RFC 5545 compliant) in `api/`:

- Parse `VTIMEZONE` components and register them with `ICAL.TimezoneService` (scoped cleanly without leaking global state across parses).
- Iterate `VEVENT` components:
  - Skip `STATUS:CANCELLED`.
  - Respect `TRANSP:TRANSPARENT` → `busy = 0`; default (`OPAQUE`) → `busy = 1`.
  - Expand recurring events (`RRULE`, `RDATE`, `EXDATE`, `RECURRENCE-ID` overrides) within the rolling window `[now - 30 days, now + 180 days]`, capped at 2,000 total occurrences per feed. A non-recurring event outside the window is skipped by reading `DTSTART`/`DTEND` alone (no full event object), and the whole scan is capped at 50,000 components, so a feed with years of one-off events cannot pin the CPU.
  - Convert timed event bounds to ISO-8601 UTC strings (`starts_at`, `ends_at`) and derive inclusive `start_date` / `end_date` (`YYYY-MM-DD`) in the household's IANA `timezone` using `Intl.DateTimeFormat`.
  - For all-day events (`isDate === true`), keep exact date values without timezone shift, converting RFC 5545 exclusive `DTEND` to inclusive `end_date`.
- On sync, replace a feed's cached rows atomically inside a single SQLite transaction (`DELETE FROM calendar_events WHERE feed_id = ?` + batch `INSERT`).
- Send `If-None-Match` (`etag`) and `If-Modified-Since` (`last_modified`); on `304 Not Modified`, update `last_synced_at`, clear `last_error`, and keep existing cached rows.

### 5.2 Background Sync Scheduler (`api/src/calendar-sync.ts`)

- Export `syncAllFamilies()` following the exact pattern of `purgeAllFamilies()` in `api/src/trash.ts` + `api/src/server.ts`.
- Interval controlled by `CALENDAR_SYNC_INTERVAL_MINUTES` (default `15`, minimum `5`, `0` disables background polling). Never runs in `NODE_ENV=test`.
- Uses exponential backoff on failing feeds (`consecutive_errors`: skip until `interval * Math.min(2 ** errors, 16)` has elapsed) so broken URLs fail gracefully and visibly in Settings without noisy retries.

### 5.3 Outbound ICS Generation (`api/src/calendar-ics.ts`)

Pure RFC 5545 serializer for `GET /api/cal/:token.ics`:

- Calendar headers: `PRODID:-//CribList//Tasks Calendar//EN`, `VERSION:2.0`, `CALSCALE:GREGORIAN`, `METHOD:PUBLISH`, `X-WR-CALNAME:CribList — <FamilyName>`, `REFRESH-INTERVAL;VALUE=DURATION:PT1H`.
- One all-day `VEVENT` per matching task with `due_date`:
  - `UID:task-<id>@criblist`
  - `DTSTAMP` from `updated_at ?? created_at`
  - `DTSTART;VALUE=DATE:YYYYMMDD`
  - `DTEND;VALUE=DATE:YYYYMMDD+1`
  - `SUMMARY`: optional `✓ ` if completed + task title + optional ` (<ContainerTitle>)`
  - `DESCRIPTION`: priority, container name, visibility, and task notes
  - `STATUS`: `COMPLETED` if completed, else `CONFIRMED`
  - `TRANSP:TRANSPARENT` (so due tasks don't block free/busy time in work calendars unless desired)
- Properly escapes `,`, `;`, `\`, newlines (`\n`), folds lines to ≤ 75 octets, and terminates lines with `\r\n`.

---

## 6. API Surface

### 6.1 Public Outbound Feed (no JWT; hashed token auth)

- **`GET /api/cal/:token`** and **`GET /api/cal/:token.ics`**
  - Resolves `cl_cal_…` token hash in `registry.db`. Invalid/revoked → `404` plain text.
  - Returns `200 text/calendar; charset=utf-8` with `Cache-Control: private, max-age=300`.

### 6.2 Authenticated Routes (`/api/v1/calendars`, under JWT guard)

All mutating bodies are validated with Zod (`@hono/zod-validator`), parameterized SQL only.

- **Outbound feed tokens (per-user):**
  - `GET /api/v1/calendars/tokens` → `{ tokens: CalendarTokenSummary[] }`
  - `POST /api/v1/calendars/tokens` `{ name?, scope?, includeCompleted? }` → `201 { token, feedUrl, calendarToken }`
  - `DELETE /api/v1/calendars/tokens/:id` → `200 { message }`
- **Inbound external calendar feeds:**
  - `GET /api/v1/calendars/feeds` → `{ feeds: CalendarFeedView[], timezone: string }`
  - `POST /api/v1/calendars/feeds` `{ name, url, color?, shareMode? }` → validates URL (SSRF check), creates the row, and returns `201 { feed, sync: { ok: false, pending: true, eventCount: 0, error: null } }` **at once**. The first sync is kicked off in the background (after the response is handed back) so a slow fetch **or a large synchronous parse** can never hold the request open past the client timeout (~15 s) and make a created feed look like a failed add. The client polls the feed row (`last_synced_at` / `last_error`) for the outcome. `POST /feeds/:id/sync` and `POST /sync` return the same `pending` shape after scheduling their syncs.
  - `PATCH /api/v1/calendars/feeds/:id` `{ name?, url?, color?, shareMode?, enabled? }` (owner-only; if `url` changes, clears `etag`/`last_modified` and re-syncs)
  - `DELETE /api/v1/calendars/feeds/:id` (owner-only; cascades `calendar_events`)
  - `POST /api/v1/calendars/feeds/:id/sync` (any caller who can see the feed; rate-limited to 1 manual sync per 15s per feed)
  - `POST /api/v1/calendars/sync` (sync all enabled feeds visible to caller)
- **Unified calendar events & availability:**
  - `GET /api/v1/calendars/events?from=YYYY-MM-DD&to=YYYY-MM-DD` (max range 93 days; defaults to current month)
    → `{ from, to, timezone, feeds, events, tasks, availability }`
    - `events`: privacy-filtered & `busy_only`-redacted events overlapping `[from, to]`.
    - `tasks`: visibility-filtered tasks with `due_date` in `[from, to]`.
    - `availability`: `Record<string, { busyCount: number; eventCount: number; taskCount: number; busyMembers: Array<{ userId: string; name: string; color: string | null; count: number }> }>`.
- **Household timezone setting:**
  - `PATCH /api/v1/calendars/settings` `{ timezone }` (validates IANA timezone via `Intl.DateTimeFormat`, updates `households.timezone`; exposed on `GET /api/v1/bootstrap` under `family.timezone`).

---

## 7. Export/Restore, Activity Stream & MCP

- **Family Export / Restore (`api/src/family-export.ts`):**
  - Add optional `timezone` on `household` and `calendarFeeds: z.array(...).default([])` to `familyExportSchema` (backwards-compatible with existing exports).
  - Non-owner exports include only feeds visible to that caller (`share_mode IN ('family', 'busy_only') OR owner_user_id = ?`) and **strip `url`** on feeds the caller does not own.
  - Cached `calendar_events` are NOT exported (rebuilt by sync); `calendar_tokens` in `registry.db` are NOT exported (same as `mcp_tokens`).
  - Restore re-inserts `calendar_feeds` with `owner_user_id` and `share_mode` preserved (skipping entries without a `url`).
- **Activity Stream (`api/src/activity.ts`):**
  - Add `'calendar'` to `ActivityEntityType`.
  - Record `calendar.feed_added`, `calendar.feed_updated`, `calendar.feed_removed`, and `calendar.settings_updated` (never including the feed URL in summary or metadata; `private` feeds log with `visibility: 'private'`).
- **MCP Server (`api/src/mcp/tools.ts`):**
  - Add two read-only tools delegating through `callFamilyRoute`:
    - `list_calendar_feeds` — list visible connected calendars and sync status.
    - `list_calendar_events` (`from`, `to`) — return visible events (with `busy_only` redaction enforced), due tasks, and per-day `availability` so an agent can answer *"When is the family free next week?"*.

---

## 8. UI / UX Design (`web/src/`)

Strictly follows every rule in `AGENTS.md`:
- Zero hardcoded hex or raw Tailwind palette colors (semantic tokens only; feed colors pick from the existing semantic palette tokens used by lists/projects).
- Never a wrapped pill/chip row as a primary single-value selector — use `SegmentedControl` (≤ 3 options) or native `<select>`.
- `h-11` (44px) primary tap targets, `h-9` (36px) secondary controls, clean down to **320px** mobile width.
- **`BottomNav.svelte` stays strictly 5 pillars.**

### 8.1 Navigation

- Add `{ kind: 'calendar' }` to `Selection` in `web/src/lib/stores/ui.ts`.
- Add **Calendar** (`CalendarDays` icon) in `Sidebar.svelte` (accessible in the desktop sidebar and mobile `Space` drawer).
- In the **Upcoming** smart view header (`web/src/routes/+page.svelte`), include a compact `h-9` **"Open Calendar →"** action so users reviewing due dates can jump straight to the shared calendar.

### 8.2 Shared Family Calendar View (`web/src/lib/components/CalendarView.svelte`)

- **Toolbar (320px-safe):**
  - Prev / Today / Next navigation buttons (`h-9`) + month/week title (`font-display`).
  - `SegmentedControl` (`[ Month | Week | Agenda ]`).
  - Native `<select>` filter: `All household` / `My calendars` / individual connected feeds.
  - Toggle button `h-9`: **Open days** (highlights days in the range where `busyCount === 0` across visible feeds).
  - `h-9` **Sync** button (calls `POST /api/v1/calendars/sync` with spinner) and **Settings** link (`/settings#calendars`).
- **Month view:**
  - Desktop (`md:`): 7-column grid showing up to 3 compact items per cell (events colored by feed semantic token + due tasks with checkbox/priority cue) + `+N more` overflow; clicking a task opens `TaskSheet.svelte`; clicking a day selects it to show full details in a compact day drawer/panel below.
  - Mobile (`< md`): compact 7-column date grid showing colored busy dots and task count badges per day; tapping a day shows that day's full event + task list directly beneath the grid (no squished desktop cells!).
- **Week & Agenda views:**
  - Chronological day cards (`bg-surface rounded-xl shadow-sm border border-line-soft p-4`) listing timed/all-day family events (showing `"Busy · <Name>"` with a subtle lock/eye-off indicator for redacted events, or full title + time + owner badge) alongside CribList due tasks (clickable to open `TaskSheet.svelte`, with 1-tap checkbox).
- **Quick-create task on a chosen day:**
  - On the selected day's detail card, include a quick inline input (`"Add task due <Date>…"`) so once you spot an open day, you can schedule a task on it immediately.

### 8.3 Due-Date Availability Picker in `TaskForm.svelte`

- Directly beneath the `<input type="date">` in `TaskForm.svelte`, show a compact availability line when a date is selected (e.g., `"Everyone is free"` in ok-tone, or `"2 family events · Busy: Shea, Sarah"`) and a collapsible `h-9` **"Check family availability"** toggle.
- Expanding it renders a compact inline mini-month grid (prev/next month, 7 columns) with subtle free/busy indicators from `GET /api/v1/calendars/events`:
  - Free days get a subtle ok highlight; busy days show member count / colored dots.
  - Tapping any day sets `task.dueDate` immediately and updates the day summary underneath.
- When no calendars are connected in the family, the toggle stays unobtrusive (a small muted link to connect calendars in Settings).

### 8.4 Settings → Calendars (`web/src/routes/settings/+page.svelte`)

New `id="calendars"` section matching the existing card shell and `Agent & MCP access` UX:

1. **Household Timezone:** native `<select>` of common IANA timezones + `"Use browser timezone"` helper button.
2. **Connected Calendars (Inbound ICS):**
   - Add form: Calendar name, ICS / webcal URL, semantic color swatch picker, Share mode `<select>` (`Busy only — show free/busy times`, `Shared with family — full details`, `Private — only me`), primary `h-11` **Add calendar** button.
   - Collapsible `<details>` **"Where do I find my ICS link?"** with concise 3-step instructions for **Google Calendar**, **Hotmail / Outlook.com**, and **Apple iCloud**.
   - List of caller's own feeds (sync status badge, last synced time, error notice if any, **Sync now**, inline Share mode `<select>`, **Remove**).
   - Read-only list of other household members' shared calendars (`Family` or `Busy only` badge, owner name — never showing their URL).
3. **Sync CribList Tasks to External Calendars (Outbound ICS):**
   - Form: Label (optional), Scope `<select>` (`All my visible tasks`, `Family shared tasks only`, `Assigned to me`), `Include completed tasks` checkbox, primary `h-11` **Create subscription link** button.
   - One-time display box with full `https://<origin>/api/cal/cl_cal_….ics` URL + **Copy URL** button + brief subscribe instructions (Google Calendar, Outlook.com/Hotmail, Apple Calendar).
   - Active links list with prefix, scope, last fetched time, and **Revoke** button.

---

## 9. Public Documentation Updates (`site/` + `README.md`)

1. **New guide: `site/src/content/docs/guides/calendars.md`** (registered in `site/astro.config.mjs` under **Guides** right after *User guide*):
   - Clear overview of how CribList calendar sync works (ICS in + ICS out, encrypted at rest, no OAuth app setup).
   - Step-by-step instructions for **Google Calendar**, **Hotmail / Outlook.com**, **Apple iCloud / Calendar**, and **Nextcloud / Fastmail / school & sports feeds** — covering *both* pulling events into CribList and subscribing to CribList due tasks from your calendar app.
   - Privacy & Share Modes table (`Private`, `Busy only`, `Family`) and honest expectations (external calendar polling intervals vs. CribList's 15-minute sync + manual Refresh button, read-only events, corporate M365 ICS restrictions).
   - Self-hosting notes (`CALENDAR_SYNC_INTERVAL_MINUTES`, `CALENDAR_ALLOW_PRIVATE_URLS`).
2. **Update `site/src/content/docs/features.md`**: Add a **Shared calendar & ICS sync** section.
3. **Update `site/src/content/docs/guides/user-guide.md`**: Mention the **Calendar** view, due-date availability hints, and link to `guides/calendars.md`.
4. **Update `site/src/content/docs/reference/configuration.md`**: Document `CALENDAR_SYNC_INTERVAL_MINUTES` and `CALENDAR_ALLOW_PRIVATE_URLS` (and `CALENDAR_ALLOW_INSECURE_HTTP`).
5. **Update `README.md`**: Add Calendar sync bullet to Features and optional env vars to Configuration table.
