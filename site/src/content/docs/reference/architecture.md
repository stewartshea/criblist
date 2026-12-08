---
title: Architecture
description: Two containers, one encrypted SQLite file per family, and why the file is the tenant boundary while visibility is a second boundary inside it.
---

## Shape

```
api/     Hono API, per-family encrypted SQLite
web/     SvelteKit client
deploy/  Docker Compose and Kubernetes manifests
docs/    Design specs
```

| Layer | Choice |
| --- | --- |
| Backend | TypeScript + [Hono](https://hono.dev), JWT auth, Zod validation |
| Frontend | [SvelteKit](https://svelte.dev/docs/kit) + Tailwind |
| Database | No external database service. SQLCipher-encrypted SQLite via `better-sqlite3-multiple-ciphers` |
| Deployment | Two containers (`api`, `web`), data on a volume |

## The tenant boundary is a file

Every family gets its own SQLCipher-encrypted SQLite file at
`db/<familyId>.db`, opened through `getFamilyClient(familyId)`. Alongside it,
`registry.db` holds only email → family routing and instance settings.

The consequence is worth stating plainly: **there is no `WHERE family_id = ?`
filter inside a family database, because there is no need for one.** The file
itself is the boundary. Every query against a family database is trusted to be
within that family by construction.

That inverts the usual review instinct. The question at each call site is not
"is this query scoped to a family?" but "has access control already run, before
this file was opened?" Authorization lives in `authz.ts`, ahead of
`getFamilyClient()` — never in a query, and never after.

:::caution[`familyId` is attacker-influenceable]
It comes straight from the JWT payload and is used to build a filesystem path.
It must pass `assertFamilyId()` / `FAMILY_ID_RE` (`^[A-Za-z0-9-]{10,64}$`)
before it touches the filesystem or a SQL string. Never interpolate a raw
`familyId` — or any other request-derived string — into a path or a query.
:::

## The inner boundary is visibility

The encrypted file protects a family from *other families*. It says nothing
about one member keeping a list to themselves, so CribList makes visibility
first-class **inside** the file.

Every project, list, and standalone task carries:

- `visibility` — `'private'` or `'family'`, and
- `owner_user_id` — the JWT `userId` of the creator/owner.

**Every read** applies, with the authenticated `userId` taken from the verified
JWT (never a body or query parameter):

```sql
WHERE (visibility = 'family' OR owner_user_id = ?)
```

Centralized as `visibilityClause(userId)` in `api/src/visibility.ts`. The rules:

1. **Reads** — every SELECT over a visibility-bearing table includes the clause,
   including counts, search, "recently updated", and every JOIN that reaches
   such a table.
2. **Writes** — an UPDATE/DELETE must match the same clause; mutating a
   `private` row you do not own is a `403`.
3. **Create** — `owner_user_id` is set from the JWT; `visibility` is validated
   as the enum but never trusted to name a different owner.
4. **Transitions** — a user may flip only their **own** row between `private`
   and `family`, and a move never *widens* visibility.
5. **Exports** — a non-owner's bulk export filters to
   `visibility = 'family' OR owner_user_id = ?` for that caller.
6. **Bridge** — a CribTracker webhook may target only a `family` list (below).

> Consequence, stated plainly: a private list is **strictly invisible** to other
> members **at the API**, not merely hidden in the client. A new route that
> forgets the clause is a data breach, not a cosmetic bug.

Family **roles** (`owner`, `admin`, `member`) govern household administration —
invites, settings, export/restore. **Visibility** governs content. They are
orthogonal: an owner does **not** automatically see a member's `private` lists
through the normal API.

## Key derivation

`CRIBLIST_MASTER_KEY` is a single instance-wide secret. Every database is keyed
by HKDF-SHA256 of it:

| Database | Salt | Info |
| --- | --- | --- |
| `db/<familyId>.db` | the family id | `criblist:db` |
| `registry.db` | `criblist:registry` | `criblist:registry` |

The `'criblist:db'` and `'criblist:registry'` strings are **part of the data
format**. Changing one re-derives every subkey and makes existing databases
unreadable with nothing to signal it.

The two `deriveKey(..., familyId, ...)` call sites — one on attach, one on
provision — must stay identical. If they drift, a database opens on one path and
fails to decrypt on the other, which is a miserable failure to diagnose.

## Registry vs family data

`registry.db` only maps email → family id and holds instance-wide settings. It
also holds the hashed MCP agent tokens (family id, label, and SHA-256 hash).
Per-family application data — projects, lists, tasks, subtasks, comments,
labels — belongs in the family namespace and must never be written to the
registry.

## API conventions

| Concern | Rule |
| --- | --- |
| Auth | JWT with a 30-day expiry, carrying `userId`, `email`, `familyId`, `role`. Never mint a token without an expiry; never trust a `familyId` from anywhere but a verified JWT. |
| Query construction | Parameterized only. Every route uses `execute({ sql: '…', args: [...] })`. |
| Body validation | Every mutating request body goes through `zod` before it touches the database. |
| Ordering | Board and task ordering uses a gap-friendly `position` column rewritten only for the moved item, inside a single transaction per drop. |
| Bulk movement | `GET /families/:id/export` and `POST /families/:id/restore`, owner/admin-gated. Extend these rather than adding a parallel import path. |
| Agent access | `POST /mcp` presents an opaque per-family token (not a JWT) and calls these same routes with the caller's visibility. See [Agent access (MCP)](./agent-access/). |

## Client-side

A quick-add or a check-off that might fail offline is queued in `localStorage`
under `criblist.outbox`, capped at the most recent 200 entries. The queue flushes
when the app mounts and every 60 seconds while it is open. That is what lets you
add a task in a basement and watch it sync later.

## The CribTracker bridge

CribList is the sibling app to
[CribTracker](https://github.com/stewartshea/cribtracker), and the two are more
useful together than apart: "the furnace filter is due" and "the diapers are
running low" are, after all, list items. CribList exposes one optional inbound
endpoint that turns CribTracker timeline events into tasks.

```
CribTracker  ──(HMAC-signed webhook)──▶  CribList  POST /bridge/cribtracker
```

- **Direction is one-way: CribTracker → CribList.** CribList pushes nothing back
  and never reads CribTracker's databases, which keeps the two encryption
  boundaries whole.
- **Events**: at minimum `low_stock` (an inventory item crossed its threshold)
  and `maintenance_due` (a maintenance schedule reached its interval or meter
  threshold).
- **Auth**: a shared HMAC-SHA256 secret, `CRIBLIST_BRIDGE_SECRET`. The request
  carries `X-CribList-Signature: sha256=<hex>` over the raw body and a
  `X-CribList-Timestamp`; a missing/wrong signature or a timestamp outside a
  five-minute window is rejected.
- **Destination**: the webhook names a **shared** list or project. It may
  **never** target a `private` list — a webhook has no `userId`, so it cannot
  satisfy the visibility predicate. A private target is a `422`.
- **Unconfigured = off**: with a blank secret the endpoint returns `503`.
- **Idempotency**: the payload carries a stable `event_id`; a repeat is a no-op,
  so a retry storm cannot create a dozen "buy furnace filter" tasks.

## On-disk layout

```
/data
├── registry.db              # email → family routing, instance settings, agent tokens
└── db/
    └── <familyId>.db        # one encrypted file per family
```

The databases are never part of an image, so image builds and pulls carry no
database state. See [Containers & volumes](./containers/).

## Port map (why 3010/3011)

CribList **must** be co-installable with CribTracker on one host, so it does not
claim CribTracker's `3000`/`3001`:

| Service | Var | Default |
| --- | --- | --- |
| api | `PORT` | `3010` |
| web | `WEB_PORT` | `3011` |

`API_PROXY_TARGET` defaults to `http://api:3010` in Compose and
`http://localhost:3010` in a single-host deployment.
