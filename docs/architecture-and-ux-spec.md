# CribList — Architecture & UX Specification

Status: living document. The audience is anyone building CribList (human or
agent). It states the intended shape of the system and the rules that must not
drift; where code and this document disagree, treat the code as the bug and
this document as the target, unless an ADR says otherwise.

---

## 1. Brand & the CribTracker relationship

CribList is a **sibling app** to [CribTracker](https://github.com/stewartshea/cribtracker),
not a module inside it and not a fork of it.

| | CribTracker | CribList |
| --- | --- | --- |
| Job | The care **log**: feeds, diapers, sleep, growth, milestones, inventory, home maintenance | The **list & board** app: Wunderlist-style lists, Trello-style projects |
| Verbs | *record* what happened | *plan* what is next |
| Data | time-series-ish records per family | projects, lists, columns, tasks |
| Default ports | API `3000`, web `3001` | API `3010`, web `3011` |
| Repo | `stewartshea/cribtracker` | `stewartshea/criblist` |

They are **designed to run side by side on one host**: different ports, the same
sign-in shape, the same theme engine, the same encryption model, and a shared
visual language (the "crib" mark; Plus Jakarta Sans for display, Inter for UI).
A household that already runs CribTracker should be able to stand CribList up
next to it and have the two feel like two rooms in one house.

### 1.1 What is deliberately shared

- **The theme engine.** 8 palettes × light/dark = 16 presets, default
  `crib-light`. See §5.
- **The encryption model.** Per-family SQLCipher file keyed by HKDF-SHA256
  from one master key. See §3.
- **The auth shape.** Email + password, JWT in an httpOnly/localStorage token,
  owner/admin/member family roles.
- **The commit discipline.** One lockfile; pinned `rollup`.

### 1.2 What is deliberately *not* shared

- **No shared database.** CribList never opens a CribTracker database, and vice
  versa. The two derive keys from their own master keys and keep their own
  data roots.
- **No shared code package (for now).** The two are siblings, not a monorepo.
  A future `@crib/shared` package is possible; it is not required and must not
  couple the two releases.

### 1.3 The CribTracker bridge (optional, one direction)

The apps are more useful together than apart: "the furnace filter is due" and
"the diapers are running low" are, after all, *list items*. CribList exposes a
single optional inbound endpoint that turns CribTracker timeline events into
tasks.

```
CribTracker  ──(HMAC-signed webhook)──▶  CribList  POST /bridge/cribtracker
```

- **Direction is one-way: CribTracker → CribList.** CribList pushes nothing
  back and never reads CribTracker's databases. This keeps the two encryption
  boundaries whole.
- **Events**: at minimum `low_stock` (an inventory item crossed its threshold)
  and `maintenance_due` (a home-maintenance schedule reached its interval or
  meter threshold).
- **Auth**: a shared HMAC-SHA256 secret, `CRIBLIST_BRIDGE_SECRET`. The request
  carries `X-CribList-Signature: sha256=<hex>` over the raw body and a
  `X-CribList-Timestamp`. Reject if the signature is absent/wrong or the
  timestamp is outside a 5-minute window (replay defense).
- **Destination**: the webhook names a **shared** list/project to drop the task
  into. It may **never** target a `private` list — a webhook has no `userId`,
  so it cannot satisfy the visibility predicate (§3.3). If the named target is
  private, the endpoint returns 422.
- **Unconfigured = off**: with a blank secret the endpoint returns `503`.
- **Idempotency**: the payload carries a stable `event_id`; a repeat with the
  same id is a no-op (dedupe table), so a retry storm cannot create a dozen
  "buy furnace filter" tasks.

Example payload:

```json
{
  "event_id": "ct_inv_2026-12-07_furnace-filter_low",
  "event": "low_stock",
  "occurred_at": "2026-12-07T14:00:00Z",
  "target": { "project_id": "prj_shared_home", "list_id": "lst_supplies" },
  "task": {
    "title": "Buy furnace filters (16x25x1)",
    "notes": "CribTracker: inventory 'Furnace filter' is at 1, reorder at 2.",
    "due_at": "2026-12-10",
    "labels": ["errands"]
  }
}
```

---

## 2. System architecture

Two containers, no external services.

```
┌───────────────────────────── host (Docker / k8s) ─────────────────────────────┐
│                                                                                │
│   browser ──▶ web (SvelteKit, :3011) ──/api proxy──▶ api (Hono, :3010)         │
│                    │                                        │                  │
│                    │  session JWT                           │  per-family      │
│                    ▼                                        ▼                  │
│              (static assets)                      <DATA_DIR>/db/<familyId>.db  │
│                                                   <DATA_DIR>/registry.db       │
│                                                                                │
│   CribTracker ──HMAC webhook──▶ api /bridge/cribtracker                        │
└────────────────────────────────────────────────────────────────────────────────┘
```

- **api** — TypeScript + [Hono], Zod request validation, JWT auth,
  `better-sqlite3-multiple-ciphers` (SQLCipher) for storage. Binds `:3010`.
- **web** — SvelteKit + Tailwind, SSR + client islands, proxies `/api` to the
  api service. Binds `:3011`. In dev, Vite proxies `/api` to
  `API_PROXY_TARGET`.
- **storage** — plain files on a mounted volume. No Postgres, no Redis.

### 2.1 Port map (why 3010/3011)

CribList **must** be co-installable with CribTracker on one host, so it does not
claim CribTracker's `3000`/`3001`. Defaults, overridable by env:

| Service | Var | Default |
| --- | --- | --- |
| api | `PORT` | `3010` |
| web | `WEB_PORT` | `3011` |

`API_PROXY_TARGET` defaults to `http://api:3010` in Compose and
`http://localhost:3010` in a shared-pod single-container deployment.

### 2.2 Source layout

```
api/                       Hono API + SQLCipher storage
  src/db-core.ts           open/encrypt, deriveKey()
  src/db-namespaces.ts     getFamilyClient(familyId), registry
  src/visibility.ts        visibilityClause(userId) — the one true predicate
  src/authz.ts             family/role + row-ownership checks
  src/routes/              projects, lists, tasks, ...
web/                       SvelteKit client
  src/app.css              [data-theme='...'] CSS variables
  tailwind.config.js       semantic token classes
  src/lib/components/      TaskSheet.svelte, BottomNav.svelte, views/…
docs/                      this spec
scripts/                   init-env.sh, update-flux-images.mjs
```

---

## 3. Privacy & tenancy model

Two nested boundaries. Get either wrong and data leaks.

### 3.1 The outer boundary — one encrypted file per family

Every family ("household") is a **tenant**, and the tenant boundary is a file:
`<CRIBLIST_DATA_DIR>/db/<familyId>.db`, a SQLCipher-encrypted SQLite database.

- The file is keyed by an **HKDF-SHA256** subkey of `CRIBLIST_MASTER_KEY`:
  - `salt = familyId`, `info = "criblist:db"`.
  - The registry DB (`registry.db`) uses `info = "criblist:registry"` with its
    own fixed salt.
- `deriveKey()` lives in `api/src/db-core.ts`; `getFamilyClient(familyId)` in
  `api/src/db-namespaces.ts`. There is **one** derivation; never a second.
- **There is no `WHERE family_id = ?` inside a family DB.** The file *is* the
  boundary. Never open another family's file to answer a request, and never
  `ATTACH` a second family (it would defeat key-per-family isolation).
- `familyId` is attacker-influenceable (it rides in the JWT) and becomes a
  **filesystem path**, so it must pass `assertFamilyId()` /
  `^[A-Za-z0-9-]{10,64}$` before it touches disk or SQL.
- `registry.db` holds only `email → familyId/userId` routing and instance
  settings. No application data.

### 3.2 The inner boundary — `private` vs. `family`

The encrypted file protects a family from *other families*. It says nothing
about a family member keeping something to themselves, so CribList makes
visibility first-class **inside** the file.

Every `projects`, `lists`, and standalone `tasks` row carries:

- `visibility TEXT NOT NULL CHECK (visibility IN ('private','family'))`, and
- `owner_user_id TEXT NOT NULL` — the JWT `userId` of the creator/owner.

- `private` — visible only to `owner_user_id`.
- `family` — visible to every member of the family.

### 3.3 The predicate — one rule, applied everywhere

**Every read** applies, with the authenticated `userId` taken from the verified
JWT (never a body/query param):

```sql
WHERE (visibility = 'family' OR owner_user_id = ?)
```

Centralized as `visibilityClause(userId)` in `api/src/visibility.ts`. Rules:

1. **Reads**: every SELECT over a visibility-bearing table includes the clause.
   This includes counts, search, "recently updated", and every JOIN that reaches
   such a table.
2. **Writes**: an UPDATE/DELETE must match the same clause. Mutating a `private`
   row you do not own is a `403`.
3. **Create**: `owner_user_id` is set from the JWT; `visibility` is validated as
   the enum but never trusted to name a different owner.
4. **Transitions**: a user may flip only their **own** row `private ⇄ family`.
   Flipping a row to `private` must not strand shared children (children
   inherit; see §4.4).
5. **Exports**: a non-owner's bulk export filters to
   `(visibility='family' OR owner_user_id=?)` for that caller.
6. **Bridge**: a webhook may target only `family` targets (§1.3).

> Consequence, stated plainly: a private project is **strictly invisible** to
> other members **at the API**, not merely hidden in the client. A new route
> that forgets the clause is a data breach, not a cosmetic bug.

### 3.4 Roles vs. visibility

Family **roles** (`owner`, `admin`, `member`) govern household administration
(invites, settings, export/restore). **Visibility** governs content. They are
orthogonal: an `owner` does **not** automatically see a member's `private`
lists through the normal API. (A deliberate, audited administrative path may
exist later; if so it is explicit and logged, never a silent widening of the
predicate.)

---

## 4. Data model (SQLite / SQLCipher)

Conventions:

- Ids are opaque strings (`prj_…`, `lst_…`, `col_…`, `tsk_…`, `sub_…`,
  `lbl_…`, `cmt_…`), generated server-side.
- Timestamps are ISO-8601 UTC TEXT (`created_at`, `updated_at`).
- Ordering uses a gap-friendly `position` (REAL or LexoRank-style TEXT),
  rewritten only for the moved item, inside a transaction.
- Enums are enforced with `CHECK`.
- Deleting a user-facing container is archival (soft), not a hard delete, so
  history survives; children are then read-only.

### 4.1 Entity relationships

```
projects 1─* lists            (a list may also float free, project_id NULL)
lists    1─* board_columns    (Board view columns; a list owns its columns)
lists    1─* tasks
board_columns 1─* tasks       (tasks.column_id, NULL in flat/List view)
tasks    1─* subtasks         (checklist items: title + done)
tasks    1─* task_comments
tasks    *─* task_labels      (via task_label_links: labels are per-list/board)
```

Notes:

- **A Project is optional grouping** (like a Trello board or a folder). A
  Wunderlist-style standalone list has `project_id IS NULL`.
- **`board_columns` belong to a list.** The **Board** view of a list groups that
  list's tasks by its columns; a list with no columns renders as a single
  "Tasks" column. Projects do not own columns — the *list* does.
- **`subtasks`** are checklist items *inside* a task (the `2/5` progress).
  Nesting a task under a task is **not** supported; use a subtask.
- **`task_labels`** is the label catalog for a list/board; the many-to-many
  assignment lives in `task_label_links`.

### 4.2 Full schema

```sql
PRAGMA foreign_keys = ON;

-- ── projects ────────────────────────────────────────────────────────────────
CREATE TABLE projects (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  description    TEXT,
  icon           TEXT,                       -- lucide name, optional
  color_token    TEXT,                       -- theme token, e.g. 'chart-2' (NEVER a hex)
  visibility     TEXT NOT NULL DEFAULT 'private'
                   CHECK (visibility IN ('private','family')),
  owner_user_id  TEXT NOT NULL,              -- JWT userId of creator
  position       REAL NOT NULL DEFAULT 1000,
  archived_at    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_projects_vis   ON projects(visibility, owner_user_id);
CREATE INDEX idx_projects_order ON projects(archived_at, position);

-- ── lists ───────────────────────────────────────────────────────────────────
-- A list is the unit that carries a [ List | Board ] view. It may belong to a
-- project or float free. It may be private or shared.
CREATE TABLE lists (
  id             TEXT PRIMARY KEY,
  project_id     TEXT REFERENCES projects(id) ON DELETE SET NULL,
  name           TEXT NOT NULL,
  description    TEXT,
  icon           TEXT,
  color_token    TEXT,
  view_mode      TEXT NOT NULL DEFAULT 'list'
                   CHECK (view_mode IN ('list','board')),  -- last-used view
  sort_mode      TEXT NOT NULL DEFAULT 'manual'
                   CHECK (sort_mode IN ('manual','due','alpha','created')),
  visibility     TEXT NOT NULL DEFAULT 'private'
                   CHECK (visibility IN ('private','family')),
  owner_user_id  TEXT NOT NULL,
  position       REAL NOT NULL DEFAULT 1000,
  archived_at    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_lists_vis     ON lists(visibility, owner_user_id);
CREATE INDEX idx_lists_project ON lists(project_id, archived_at, position);

-- ── board_columns ───────────────────────────────────────────────────────────
-- The columns of a list's Board view. A list with none renders one implicit
-- column named "Tasks". wip_limit is an advisory soft cap (visual only).
CREATE TABLE board_columns (
  id          TEXT PRIMARY KEY,
  list_id     TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  color_token TEXT,                          -- header token, never a hex
  wip_limit   INTEGER,                       -- NULL = no limit
  is_done_col INTEGER NOT NULL DEFAULT 0
                CHECK (is_done_col IN (0,1)),-- cards here count as done
  position    REAL NOT NULL DEFAULT 1000,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_columns_list ON board_columns(list_id, position);

-- ── tasks ───────────────────────────────────────────────────────────────────
-- A task is a list item (List view) and, when column_id is set, a board card.
-- parent_task_id is intentionally absent: use subtasks for a checklist.
CREATE TABLE tasks (
  id            TEXT PRIMARY KEY,
  list_id       TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  column_id     TEXT REFERENCES board_columns(id) ON DELETE SET NULL,
  title         TEXT NOT NULL,
  notes         TEXT,
  done          INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0,1)),
  starred       INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0,1)),
  due_at        TEXT,                        -- ISO date or datetime, nullable
  remind_at     TEXT,
  repeat_rule   TEXT,                        -- RFC-5545-ish RRULE or NULL
  assignee_user_id TEXT,                     -- a family member, or NULL
  priority      INTEGER NOT NULL DEFAULT 0
                  CHECK (priority BETWEEN 0 AND 3), -- 0 none .. 3 urgent
  -- visibility lives on the task too, so a *standalone* task (in a flat
  -- "list of one-offs") is scoped identically to a list.
  visibility    TEXT NOT NULL DEFAULT 'private'
                  CHECK (visibility IN ('private','family')),
  owner_user_id TEXT NOT NULL,
  position      REAL NOT NULL DEFAULT 1000,  -- within column (board) or list
  completed_at  TEXT,
  archived_at   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_tasks_list    ON tasks(list_id, archived_at, position);
CREATE INDEX idx_tasks_column  ON tasks(column_id, position);
CREATE INDEX idx_tasks_vis     ON tasks(visibility, owner_user_id);
CREATE INDEX idx_tasks_due     ON tasks(done, due_at);
CREATE INDEX idx_tasks_starred ON tasks(starred, done);
CREATE INDEX idx_tasks_assignee ON tasks(assignee_user_id);

-- ── subtasks ────────────────────────────────────────────────────────────────
-- Checklist items inside a task. Progress = COUNT(done)/COUNT(*), rendered
-- as the '2/5' pill and the board card's progress bar. Inherits the parent
-- task's visibility; carries no owner of its own.
CREATE TABLE subtasks (
  id         TEXT PRIMARY KEY,
  task_id    TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  done       INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0,1)),
  position   REAL NOT NULL DEFAULT 1000,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_subtasks_task ON subtasks(task_id, position);

-- ── task_labels ─────────────────────────────────────────────────────────────
-- The label catalog for a list (shared across its board columns and its List
-- view). color_token names a theme token, never a raw hex, so labels stay
-- legible in all 16 presets.
CREATE TABLE task_labels (
  id          TEXT PRIMARY KEY,
  list_id     TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  color_token TEXT NOT NULL DEFAULT 'chart-1',
  position    REAL NOT NULL DEFAULT 1000,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (list_id, name)
);
CREATE INDEX idx_labels_list ON task_labels(list_id, position);

-- assignment (many-to-many task ⇄ task_labels)
CREATE TABLE task_label_links (
  task_id  TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES task_labels(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, label_id)
);
CREATE INDEX idx_label_links_label ON task_label_links(label_id);

-- ── task_comments ───────────────────────────────────────────────────────────
CREATE TABLE task_comments (
  id             TEXT PRIMARY KEY,
  task_id        TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL,
  body           TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_comments_task ON task_comments(task_id, created_at);
```

### 4.3 Derived views (no extra tables)

- **Inbox** — tasks across every list/project the caller can see with
  `done = 0`, ordered by `created_at DESC`. The default first tab.
- **Today** — `done = 0 AND due_at <= end_of_today` (plus overdue), the
  cross-list focus view.
- **Starred** — `starred = 1 AND done = 0`.
- **My Private Space** — rows where `visibility = 'private' AND owner_user_id = me`.
- **Family Shared Space** — rows where `visibility = 'family'`.

Each is the same `visibilityClause(userId)` with one more predicate; none is a
separate store, so nothing can fall out of sync.

### 4.4 Inheritance & moves

- A task's effective scope is its **list's** scope unless the task itself is
  standalone (`list_id` into a flat "one-offs" list is still a real list). The
  rule of thumb: **the narrowest of (task, list, project)** wins for *write*
  ownership, and visibility is never *widened* by a move.
- Moving a task from a `private` list to a `family` list requires the caller to
  own the source and have write access to the target; the task's own
  `visibility`/`owner_user_id` are re-derived from the target list, not trusted
  from the client.
- Flipping a list `family → private` is allowed only for its owner and does not
  retroactively hide already-shared children that were copied elsewhere; those
  copies carry their own rows.

---

## 5. Design system

### 5.1 Theme engine (mandatory)

- **8 palettes × light/dark = 16 presets**, default **`crib-light`**:
  `crib, forest, sage, slate, espresso, terracotta, ocean, blush`.
- Defined as CSS variables in `web/src/app.css` under `[data-theme='…']`,
  switched at runtime by `ThemePicker.svelte` + `theme.ts`, with an in-app
  custom-theme editor.
- **Never hardcode a color.** Tailwind maps the variables to semantic classes
  in `tailwind.config.js`:

  | Purpose | Classes |
  | --- | --- |
  | Surfaces | `bg-page`, `bg-surface`, `bg-surface2` |
  | Text | `text-ink`, `text-ink-soft` |
  | Brand | `bg-primary`/`text-on-primary`, `bg-accent`/`text-on-accent`/`bg-accent-soft` |
  | Lines | `border-line`, `border-line-soft` |
  | Status | `bg-danger`/`text-danger-text`/`border-danger-line`, `bg-ok`/`text-ok-text`/`border-ok-line` |

  A raw `bg-green-600` or `#2f6d3f` renders wrong (or invisibly) in 15 of the
  16 presets. Label/column colors come from `--chart-1…--chart-6` tokens.

### 5.2 Typography & shells

- Display/headings: `font-display` (Plus Jakarta Sans). UI/body: `font-sans`
  (Inter). No third family.
- Standard card: `bg-surface rounded-xl shadow-sm border border-line-soft p-4`;
  board cards tighten to `p-3`.
- Tap targets: primary `h-11` (44px); secondary/segmented `h-9` (36px).
- Detail editing: **`TaskSheet.svelte`**, a `vaul-svelte` bottom drawer.

---

## 6. UX specification

Two form factors, two dominant shapes of work — and one toggle between two
views of the *same data*.

### 6.1 The five pillars on mobile

`BottomNav.svelte` is `md:hidden`, uses 48×48px targets, and has **at most 5
destinations**:

```
┌───────────────────────────────────────────────────────────┐
│  Inbox      Today      ★ Starred     Private     Family    │
│  (tray)     (sun)      (star)        (lock)      (users)   │
└───────────────────────────────────────────────────────────┘
```

| Pillar | What it is |
| --- | --- |
| **Inbox** | every open task across the household, newest first — the catch-all |
| **Today** | due today + overdue, across lists — the focus view |
| **Starred** | `★` items — the "keep an eye on this" set |
| **My Private Space** | everything `visibility='private'` that I own |
| **Family Shared Space** | everything `visibility='family'` |

Projects and lists live *inside* Private/Family (a "spaces" browser one level
down); they are not additional bottom-nav pillars.

### 6.2 Mobile-first (default)

Mobile is the default and the constraint. Design at the narrowest width first.

- **List view is the mobile default.** A list opens as rows with a quick-add
  box pinned at the top; the task sheet opens over the list, not a new page.
- **Thumb-first**: the checkbox (complete) sits on the left, the star on the
  right, both full-height hit areas. Detail editing is the sheet.
- **Never a wrapped pill row.** Single-value pickers are `<select>` or the
  trigger-button listbox; only the `[ List | Board ]` segmented control and
  multi-select filter chips may sit in a row.
- **Board view on mobile never breaks**: `< md` renders either a **single-column
  switcher** or **`snap-x snap-mandatory` full-width column cards** — never a
  shrunken desktop board. Verify at 320px before shipping.

### 6.3 The `[ List | Board ]` switcher

A compact segmented control, top-right of a list/project header. Two states.
It switches the *presentation*, not the data; `lists.view_mode` remembers the
last choice.

```
 Groceries                         [ List | Board ]
```

### 6.4 List view — "Wunderlist mode"

The speed path.

- **Quick-add at the top.** Type a title, `Enter`, keep typing. No modal for
  the common case. Works offline into the outbox.
- **Grouping**: by section/column header when present, else a flat list.
- **The row**:
  `( )  Task title sentences        ★  ⏰ Tomorrow   2/5`
  - 1-tap checkbox on the left — the satisfying primary action.
  - `★` star toggle on the right — immediate, no confirm.
  - due-date pill and subtask-count pill on the row.
- **Completed drawer at the bottom**: collapsed by default; expands to reveal
  done items with an inline "clear completed". Completed items never interleave
  with open ones.

### 6.5 Board view — "Trello Kanban mode"

The planning path.

- **Desktop (`md:flex`)**: horizontal-scrolling columns, each `w-72 shrink-0`:
  - header: column name, count, optional `wip_limit` badge; token color accent.
  - **draggable cards** between columns (position rewritten transactionally);
  - **reorderable columns** — drag a column by its handle, or use the column
    menu's **Move left** / **Move right**; the menu also **adds a column to the
    left or right** of an existing one, so a new stage can sit earlier in the
    flow rather than only at the end. A reorder rewrites the board's column
    positions in one transaction (`POST /columns/reorder`);
  - **label color bars** from theme tokens; **due badges**; **checklist
    progress** (`2/5` + a bar); **assignee avatar pills**;
  - **column quick-add** at the foot of each column.
- **Mobile (`< md`)**: single-column switcher *or* `snap-x snap-mandatory`
  full-width (`w-screen`-minus-gutter) column cards with `snap-start`.
- Tapping a card opens `TaskSheet.svelte` (same component as List view).

### 6.6 Space model (Private vs. Family in the UI)

The UI mirrors §3.2 so a person can *reason* about privacy:

- **My Private Space** shows `visibility='private'` rows the caller owns. The
  lock icon in the bottom nav says "only you".
- **Family Shared Space** shows `visibility='family'` rows.
- Creating a project/list/task defaults to **Private** (safe default) with a
  one-tap "Share with family" in the task sheet; the header shows a lock/people
  chip that reflects the current visibility.
- The badge is *honest*: it reflects what the API enforces, not a client-side
  filter. (If it ever disagrees, the API is right.)

### 6.7 Feedback & offline

- Toasts: fixed top-right, `Check`/`AlertCircle`, 6s auto-dismiss.
- Offline: writes queue under `criblist.outbox` (cap 200) and flush on mount +
  every 60s. Quick-add and check-off are the canonical offline writes.

---

## 7. Security notes

- `CRIBLIST_MASTER_KEY` and `JWT_SECRET` are mandatory; no defaults. The API
  resolves both before binding a port. (For sibling installs, the code falls
  back to `CRIBTRACKER_MASTER_KEY` / `CRIBTRACKER_DATA_DIR` when the
  `CRIBLIST_*` name is unset.)
- The master key cannot be rotated; back it up off-box.
- Parameterized SQL only; the visibility predicate binds `userId` as a `?`.
- Validate every mutating body with Zod; derive `owner_user_id` server-side.
- `familyId` from the JWT must pass `assertFamilyId()` before any path/SQL use.
- The bridge (§1.3) is HMAC-verified, timestamp-windowed, idempotent, and
  `family`-target-only.

---

## 8. Open questions / future

- A shared `@crib/*` package (theme + tokens) extracted across the two apps.
- Audited admin path to a member's `private` rows (explicit, logged, off by
  default) — only if a real need appears; it weakens §3.3 and needs an ADR.
- Recurrence expansion engine and best-effort natural-language quick-add
  ("water plants every 3 days").
- Cross-blood webhook events beyond `low_stock` / `maintenance_due` (e.g.
  vaccination due, appointment soon).

[Hono]: https://hono.dev
