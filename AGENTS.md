# Agent Rules for CribList

CribList is the sibling app to **CribTracker**. CribTracker is the care log
(feeds, diapers, sleep, inventory, home maintenance); CribList is the list and
board app — Wunderlist-style speed for home and personal lists, Trello-style
Kanban for family and private projects. They share a design language, a
per-family encryption model, and a sign-in, and they are designed to run side
by side (CribList on **3010/3011**, CribTracker on **3000/3001**).

## UX Rules

- **Never use a wrapped/multi-row pill or chip list as a primary selector**
  (e.g. category/tab pickers, view pickers). It breaks on mobile web (wraps
  unpredictably, wastes vertical space, hard to scan/tap). This has been
  flagged multiple times — do not reintroduce it.
  - For a plain enum with no icons (project type, list color name, priority,
    repeat rule, etc.), use a native `<select class="w-full px-3 py-2 border
    border-line rounded-md">`.
  - For a picker that needs an icon or color per option (project/list color,
    label picker), use the custom trigger-button + backdrop-dismiss listbox
    pattern — native `<select>` can't render swatches, and a wrapped pill row
    is banned regardless.
  - Segmented/toggle buttons (2-3 options max, e.g. **`[ List | Board ]`** view
    switcher, or Cards/Table) are fine and should stay compact, not wrap.
  - Multi-select tag/filter chips (e.g. the label filter on a board) are a
    different pattern and are fine to wrap — the ban above is specifically
    about *single-value* navigation/selection pickers.

### The two list/board view modes

Every List and Project can be viewed two ways. The switcher is a compact
segmented `[ List | Board ]` toggle — never a wrapped pill row.

- **List view (Wunderlist mode)** — the fast path, the default on mobile:
  - A **quick-add input** pinned at the top: type a title, press Enter, keep
    typing. No modal for the common case.
  - Tasks **grouped by section** (or by board column) when the list has them,
    otherwise a **flat** list. Completed items are never interleaved.
  - A **satisfying 1-tap checkbox** on the left — the whole row's primary
    action, big enough to hit without aiming.
  - A **star (`★`) toggle on the right** to move the item into Starred. One
    tap, fires immediately, no confirm.
  - **Due date and subtask-count pills** on the row (e.g. `Tomorrow`, `2/5`).
  - A **collapsible "Completed" drawer at the bottom** — collapsed by default,
    expands to show the done items with an inline "clear completed" action.

- **Board view (Trello Kanban mode)** — the planning path:
  - **Desktop (`md:flex`)**: horizontal-scrolling columns, each
    `w-72 shrink-0`, with **draggable cards** between columns, a **column
    quick-add** at the foot of each column, **label color bars** drawn from
    semantic theme tokens (never a hardcoded hex), **due badges**, a
    **checklist progress bar** (`2/5` + a bar), and **assignee avatar pills**.
  - **Mobile (`< md`)**: never a squished desktop board. Render either a
    **single-column switcher** (a dropdown/tabs to flip between columns) or
    **full-width column cards in a horizontal `snap-x snap-mandatory` track**
    with `snap-start` columns. Mobile must never break — test the narrowest
    width before shipping a board change.

## Design Principles

- **Never hardcode colors.** CribList has the same theme engine as CribTracker:
  **8 palettes × light/dark = 16 presets**
  (crib/forest/sage/slate/espresso/terracotta/ocean/blush), defaulting to
  **`crib-light`** derived from the CribList/CribTracker mark, defined as CSS
  variables in `web/src/app.css` under `[data-theme='...']`, switchable at
  runtime via `ThemePicker.svelte` + `theme.ts`, with a matching custom-theme
  editor. Tailwind exposes them as semantic classes in `tailwind.config.js`:
  `bg-page`, `bg-surface`, `bg-surface2`, `text-ink`, `text-ink-soft`,
  `bg-primary`/`text-on-primary`, `bg-accent`/`text-on-accent`/`bg-accent-soft`,
  `border-line`/`border-line-soft`, `bg-danger`/`text-danger-text`/
  `border-danger-line`, `bg-ok`/`text-ok-text`/`border-ok-line`. A hardcoded hex
  or raw Tailwind palette color (e.g. `bg-green-600`, `#2f6d3f`) renders wrong
  (or invisibly) in every theme except the one you happened to eyeball.
  - Board **label colors** and list swatches are *theme tokens*, not fixed
    hexes — a label picks from `--chart-1`…`--chart-6` (or the accent/ok/warn/
    danger families) so it stays legible in all 16 presets.
- **Typography**: headings/display text use `font-display` (Plus Jakarta Sans,
  warm humanist geometric sans); body/UI text uses the default `font-sans`
  (Inter). Don't add a third family.
- **Card shell**: `bg-surface rounded-xl shadow-sm border border-line-soft p-4`
  is the standard content-card pattern. Match it for new cards rather than
  inventing a new radius/shadow/border combination. Board cards use the same
  shell, tightened (`p-3`) to fit a column.
- **Tap targets**: primary actions use **`h-11` (44px)**; secondary/segmented
  controls use **`h-9` (36px, only for non-primary actions)**. Don't ship a
  tappable element smaller than `h-9` on a page that renders on mobile. The
  board card's 1-tap checkbox and star must each meet the 44px target even
  though the card is visually dense — pad the hit area, not the glyph.
- **Task/project detail editing**: **`TaskSheet.svelte`** — a `vaul-svelte`
  bottom drawer — is the one established pattern for "open a task/project to
  edit it" (title, notes, due date, labels, assignee, subtasks, comments,
  project/list move, visibility). Tapping a card or a row opens it. Don't
  introduce a second modal/dialog primitive for the same job.
- **Mobile nav**: **`BottomNav.svelte`** is `md:hidden`, uses 48×48px minimum
  touch targets, and carries **at most 5 pillars** — no more. The intended
  five: **Inbox, Today, Starred, Private, Family** (see the space model in the
  architecture spec). Route new top-level destinations through it instead of
  bolting on a second mobile nav.
- **Feedback**: use the existing toast pattern for save/delete confirmations
  and errors — fixed top-right, `Check`/`AlertCircle` icon, 6s auto-dismiss.
  Don't add a second alert/toast mechanism.
- **Widths**: page content is capped at `max-w-6xl` (root `<main>`); individual
  forms/detail cards are capped at `max-w-2xl`. On a `max-w-6xl`-wide
  container, avoid `justify-between` on a row that has a fixed-width control
  next to a small one — it stretches them apart on wide screens; prefer `gap-3`.

## Data Management Principles

- **Per-family encrypted namespaces are the tenant boundary.** Every family
  gets its own SQLCipher-encrypted SQLite file (`{familyId}.db` under
  `CRIBLIST_DATA_DIR/db/`), opened via `getFamilyClient(familyId)`
  (`api/src/db-namespaces.ts`). There is no `WHERE family_id = ?` filter inside
  a family DB because the file itself *is* the boundary — never open another
  family's DB file to answer a request; access control belongs in `authz.ts`,
  before `getFamilyClient()` is ever called.
- **Private vs. Family visibility is first-class *inside* a family DB.** The
  family file is the outer boundary; visibility is the inner one. Every
  `projects`, `lists`, and standalone `tasks` row carries:
  - `visibility` — `'private'` or `'family'` (CHECK constraint
    `visibility IN ('private','family')`), and
  - `owner_user_id` — the JWT `userId` that created/owns it.

  **Every read query in the API must enforce visibility**, and it does so with
  the authenticated `userId` from the verified JWT (never a body/query param):

  ```sql
  WHERE (visibility = 'family' OR owner_user_id = ?)
  ```

  A private project/list is **strictly invisible** to other family members in
  the API — not merely hidden in the UI. A private row must never leak through
  a join, a count, a search, or a bulk export to a caller who is not its
  owner. When you add a route, add the clause; when you add a join, carry it
  onto every joined private-able table. Writes must likewise reject mutating a
  `private` row the caller does not own (403, not 404, is fine, but do not
  silently allow it). Details and the shared `visibilityClause(userId)` helper
  live in `api/src/visibility.ts` — use it, do not hand-roll the predicate.
- **Key derivation**: each family DB is keyed by an HKDF-SHA256 subkey derived
  from a single `CRIBLIST_MASTER_KEY` (`deriveKey()` in `api/src/db-core.ts`,
  salt = familyId, info = `'criblist:db'`; the registry DB uses its own fixed
  salt/info, info = `'criblist:registry'`). Never derive a key any other way,
  never reuse a subkey across families or purposes, and never log or expose
  `CRIBLIST_MASTER_KEY` or a derived key. Both `CRIBLIST_MASTER_KEY` and
  `JWT_SECRET` are required with no defaults; the API refuses to boot without
  them. `CRIBLIST_MASTER_KEY` must be set via env in any deployed environment
  (enforced by the `${VAR:?...}` in `docker-compose.yml`, generate with
  `openssl rand -hex 32`). For sibling-install convenience the code accepts the
  CribTracker spelling `CRIBTRACKER_MASTER_KEY` (and `CRIBTRACKER_DATA_DIR`) as
  a fallback when the `CRIBLIST_*` name is unset, so a shared `.env` keeps
  working.
- **`familyId` is attacker-influenceable** (it comes straight from the JWT
  payload) and is used to build a filesystem path. It must pass
  `assertFamilyId()` / `FAMILY_ID_RE` (`^[A-Za-z0-9-]{10,64}$`) before it
  touches the filesystem or a SQL statement. Never interpolate a raw
  `familyId`, or any other request-derived string, into a file path or a SQL
  string.
- **Parameterized queries only.** Every existing route uses `execute({ sql:
  '... WHERE x = ?', args: [...] })` — never string-concatenate user input
  into SQL. Keep it that way for every new route. (The visibility predicate is
  still parameterized: `?` bound to the JWT `userId`, never interpolated.)
- **Validate every mutating request body with `zod`** before it touches the
  DB — this is already the pattern in all route files that accept a body;
  don't hand-roll validation for a new one. `visibility` and `owner_user_id`
  are server-derived on create (owner = JWT `userId`) and validated on update
  (`visibility` is the enum; a caller may only flip their own rows).
- **Registry vs. family data**: `registry.db` only maps email →
  familyId/userId and holds instance-wide settings (`app_settings`). Never
  write per-family application data (projects, lists, tasks, comments) there —
  it belongs in the family namespace DB.
- **Ordering & drag**: board/task ordering is an explicit, gap-friendly
  `position` (REAL or a LexoRank-style string) column, updated inside a single
  transaction per drop. Never renumber the whole column on every drag, and
  never trust a client-sent full ordering array without re-validating that the
  caller owns/has access to every id in it.
- **Auth tokens**: JWTs are signed with a 30-day expiry
  (`jwt.sign(..., { expiresIn: '30d' })` in `api/src/routes/auth.ts`) and carry
  `userId`/`email`/`familyId`/`role`. Never mint a token without an expiry, and
  never trust a `familyId` from anywhere except a verified JWT.
- **Offline queueing**: client-side writes that might fail offline are queued
  under the `criblist.outbox` localStorage key (capped to the most recent 200
  entries) and flushed on page mount plus every 60s. Reuse this exact shape for
  new offline-capable mutations rather than inventing a new queue. Quick-add in
  List view is the canonical offline-capable write — it must succeed into the
  outbox even with no connection.
- **Bulk data escape hatch**: `GET /families/:id/export` and
  `POST /families/:id/restore` (owner/admin-gated) are the sanctioned way to
  move data in/out of a family in bulk. A restore must re-apply the
  `visibility`/`owner_user_id` rows as given; an export requested by a non-owner
  filters to `visibility = 'family' OR owner_user_id = ?` for that caller.
  Extend these instead of adding a parallel bulk-import/export mechanism.

## CribTracker Bridge

CribList may receive signed webhooks from a sibling CribTracker instance —
**low stock** (an inventory item is running out) and **due maintenance** (a
schedule is due) are the two events — and turn each into a CribList task
(`POST /bridge/cribtracker`, HMAC-verified with `CRIBLIST_BRIDGE_SECRET`).
Rules:

- The bridge is **opt-in and unconfigured by default** (blank secret → 503).
- It authenticates with the shared HMAC secret, not a user JWT, and it may only
  ever target a **shared/family** list or project — never a private one. A
  webhook has no `userId`, so it cannot satisfy the visibility predicate for
  private rows.
- The dependency points one way: **CribTracker → CribList**. CribList must not
  reach into CribTracker's databases.

## Toolchain Pins

`rollup` is pinned EXACT (`4.63.4`) in `web/package.json`. Do not bump it,
and do not let the lockfile drift from it, until the Svelte 5 migration.
Kit ships a Svelte-5 runes module that its build injects into every SSR chunk;
only `4.63.4` tree-shakes it away, and every other version renders
`ReferenceError: $state is not defined` at SSR. Keep the pin and keep the one
root lockfile the images install from.
