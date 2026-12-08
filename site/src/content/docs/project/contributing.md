---
title: Contributing
description: How to contribute to CribList, and the rules the codebase depends on.
---

Contributions are welcome — issues, documentation, and code.

## Start with `AGENTS.md`

The repository root has an [`AGENTS.md`](https://github.com/stewartshea/criblist/blob/main/AGENTS.md)
that documents the design system, the two-list-view UX, the tenant boundary, and
the visibility rule. Read it before writing code. It is short, and most of it
exists because something was already got wrong once.

## Local setup

You need Node.js 22+ and Docker with Compose v2.

```bash
git clone https://github.com/stewartshea/criblist.git
cd criblist
npm install          # installs the api and web workspaces, and arms the git hooks
./scripts/init-env.sh
npm run dev          # docker compose up
```

Or run the services directly:

```bash
# terminal 1
cd api && npm run dev

# terminal 2
cd web && npm run dev
```

`npm run db:init` creates the registry database. Per-family databases are
created on first access. `npm run seed:test` seeds a family with credentials
(`test@example.com` / `TestPass123!`); it is idempotent.

## Tests

```bash
npm test                     # both workspaces
npm test --workspace api     # vitest
npm run check --workspace web  # svelte-check (types)
```

CI runs all three — API tests, the web type-check and build, and the docs site
build — on every pull request. Run them locally before you open one.

## Conventions that are not negotiable

These are the ones that will be reviewed hardest, because violating them is
either a security hole or an unrecoverable data bug.

**The tenant boundary.** Every family gets its own encrypted SQLite file. There
is no `WHERE family_id = ?` filter inside a family database because the file
*is* the boundary. Never open another family's file to answer a request.
Authorization belongs in `authz.ts`, before the family database is ever opened.

**Visibility is enforced on every read.** Every project, list, and standalone
task carries `visibility` and `owner_user_id`, and every read applies
`visibilityClause(userId)` — with the `userId` from the verified JWT, never a
body or query parameter. Writes must reject mutating a `private` row the caller
does not own. When you add a route, add the clause; when you add a join, carry
it onto every joined visibility-bearing table. Do not hand-roll the predicate.

**Key derivation.** Family keys come from HKDF-SHA256 of `CRIBLIST_MASTER_KEY`
(or the sibling `CRIBTRACKER_MASTER_KEY`), salt = familyId, info = `'criblist:db'`.
Never derive a key any other way, never reuse a subkey across families or
purposes, never log or expose the master key or a derived key.

**The derivation strings are the data format.** `'criblist:db'` and
`'criblist:registry'` are part of the on-disk format. Changing one makes every
existing database unreadable with no error to signal it. The two
`deriveKey(..., familyId, ...)` call sites must stay identical to each other.

**Never trust `familyId`.** It comes straight from the JWT payload and is used
to build a filesystem path. It must pass `assertFamilyId()` / `FAMILY_ID_RE`
(`^[A-Za-z0-9-]{10,64}$`) before it touches the filesystem or a SQL string.

**Parameterized queries only.** Never concatenate request-derived input into
SQL.

**Validate mutating bodies with `zod`** before they reach the database, and
derive `owner_user_id` server-side.

**Registry vs family data.** `registry.db` only maps email → familyId and holds
instance settings and hashed agent tokens. Per-family application data never
goes there.

**Never hardcode colours.** The app has 8 palettes × light and dark as CSS
variables in `web/src/app.css`, surfaced through semantic Tailwind classes
(`bg-surface`, `text-ink`, `bg-primary`, `border-line`, …). A hardcoded hex
renders wrong in every theme except the one you eyeballed. Board label and
column colors come from `--chart-1…--chart-6`.

**Two font families.** Plus Jakarta Sans for display headings, Inter for body
and UI. Not a third.

## UI patterns that already exist

Inventing a second version of something is how a codebase drifts.

| Job | Use |
| --- | --- |
| Primary action | `h-11` (44px). Never ship a tappable element under `h-9` on a mobile page. |
| Content card | `bg-surface rounded-xl shadow-sm border border-line-soft p-4` (board cards tighten to `p-3`) |
| Add/edit a task or project | `TaskSheet.svelte` — the one bottom-drawer pattern |
| Primary nav on mobile | `BottomNav.svelte`, 48×48px minimum targets |
| Save/delete feedback | The existing toast — do not add a second alert mechanism |
| Icons | `lucide-svelte`, at the app's stroke weight |
| Plain enum picker | Native `<select>` |
| Picker needing icons or swatches | The custom trigger + backdrop-dismiss listbox |

**A wrapped or multi-row pill/chip list is banned as a primary selector.** It
wraps unpredictably on mobile web, wastes vertical space, and is hard to scan
and tap. This has been flagged more than once. The compact `[ List | Board ]`
segmented control and multi-select filter chips are the exceptions.

## Pull requests

1. Branch from `main`.
2. Make the change, and run `npm test`.
3. Explain *why* in the description — a diff is self-evident, the reasoning is
   not.
4. Call out anything touching key derivation, the tenant boundary, visibility,
   or a schema migration explicitly, so a reviewer knows to look.

Every commit needs a `Signed-off-by:` trailer (the
[Developer Certificate of Origin](https://developercertificate.org/)).
`git commit --signoff` adds it, and a git hook armed by `npm install` refuses a
commit without one. To fix a branch that is already written:

```bash
git rebase --signoff <base-branch>
```

## Releasing

Releases are cut by hand from `main`, by someone with write access, by pushing
a date-based tag:

```bash
git tag -a v2026.12.07 -m v2026.12.07
git push origin v2026.12.07
```

The `build-containers` workflow then publishes the images as
`ghcr.io/stewartshea/criblist/{api,web}:v2026.12.07` (and moves `latest` to
them). A release is a statement that this commit is safe to run against someone
else's household, so it is a deliberate act, not a schedule.

One consequence for pull requests: if your change touches the schema, say so in
the PR title or description. A migration is the one change a self-hoster must
not read as a feature.

## Security

Do not open a public issue for a vulnerability. Use a
[private security advisory](https://github.com/stewartshea/criblist/security/advisories/new).
