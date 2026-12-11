# CribList

Lists you can fly through and boards you can think on — free, open source, and
yours to run. CribList is a self-hosted home for the lists and projects a
household actually keeps: groceries and the hardware-store run, chores, packing,
gift ideas, and the bigger shared efforts (the move, the renovation, the trip)
that need more than a checkbox.

It is the sibling app to [CribTracker](https://github.com/stewartshea/cribtracker).
CribTracker is the care log; CribList is the list and board app. They share a
design language and a per-family encryption model, they sign in the same way,
and they are built to run side by side — CribList on **3010/3011**, CribTracker
on **3000/3001** — so one host can serve both without a port collision.

The feel is the point. **Wunderlist** speed for everyday lists — a quick-add
box, one satisfying tap to check something off, a star that means something, and
done items out of your way. **Trello** structure when a project grows up —
columns you drag cards across, labels, due dates, checklists, and assignees.
Same data, two ways to see it, switched with one compact `[ List | Board ]`
toggle.

Run it yourself with Docker — that is how it is designed, and it is free forever
with no account. Every family's database is encrypted at rest with a key only
you hold.

## Features

- **Lists** — quick-add, reorder, sections, due dates, subtasks, notes
- **Boards** — Kanban columns, drag cards between them, per-column quick-add
- **Two views, one list** — Wunderlist-style List view and Trello-style Board
  view, toggled per list/project
- **Private by default, shared on purpose** — every project, list, and task is
  `private` (only you) or `family` (everyone in the household), enforced in the
  API, not just the UI
- **Starred & Today** — a cross-cutting starred view and a focused "what's due"
  view, no matter which list an item lives in
- **Labels, due dates, checklists, assignees** — the Trello vocabulary, themed
  rather than hardcoded so it reads correctly in all 16 presets
- **Comments & subtasks** — a task carries its own thread and its own checklist
- **Shared family access** — invite caregivers, owner/admin/member roles
- **Offline queue** — a quick-add made without a connection is queued and
  replayed
- **Export / restore** — move a family's whole dataset as JSON
- **Themes** — 8 palettes × light/dark, plus a custom theme editor
- **Shared calendar & ICS sync** — pull family calendars in as standard `.ics` /
  `webcal://` feeds (Private, Busy only, or Family), push due tasks back out as a
  revocable `.ics` link, and plan around everyone on one shared Calendar view —
  no OAuth app setup, and secret feed URLs encrypted at rest
- **CribTracker bridge (optional)** — turn CribTracker's low-stock and
  due-maintenance events into CribList tasks in a shared list

## Quick start

```bash
git clone https://github.com/stewartshea/criblist.git
cd criblist
./scripts/init-env.sh   # writes .env with freshly generated secrets
docker compose up -d
```

The web client is on <http://localhost:3011>, the API on
<http://localhost:3010/health>.

### About the master key

CribList encrypts every family's database with a key derived from
`CRIBLIST_MASTER_KEY`, and there is no default — deliberately. If the value is
missing or blank the API refuses to start, and `docker compose` fails during
variable interpolation with:

```
error while interpolating services.api.environment.[]:
required variable CRIBLIST_MASTER_KEY is missing a value
```

`./scripts/init-env.sh` generates the key for you (`openssl rand -hex 32`) and
writes a `.env` at mode `0600`. It refuses to overwrite an existing `.env`,
because the key cannot be rotated once family databases exist.

Losing this key means losing every family's data. Back it up separately from
the data volume.

## Configuration

| Variable | Required | Purpose |
| --- | --- | --- |
| `CRIBLIST_MASTER_KEY` | in production | Hex secret that keys every per-family database. `openssl rand -hex 32` |
| `JWT_SECRET` | in production | Signs session JWTs |
| `CRIBLIST_DATA_DIR` | no | Data root. Default `/data` in Compose, `./data` locally |
| `PORT` | no | API port. Default `3010` (CribTracker uses `3000`) |
| `WEB_PORT` | no | Web port. Default `3011` (CribTracker uses `3001`) |
| `ADMIN_EMAIL` | no | Platform admin email. Promoted on register/login and at boot |
| `SIGNUP_ENABLED` | no | Set to enable open registration |
| `PUBLIC_URL` | no | Origin used in verification/reset emails |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | no | Seed outbound email for invitations, verification, and password reset. Once saved in the Platform Admin panel, the stored values win |
| `API_PROXY_TARGET` | no | Where the web server forwards `/api` |
| `CRIBLIST_BRIDGE_SECRET` | no | HMAC secret for the CribTracker bridge. Blank disables it |
| `CALENDAR_SYNC_INTERVAL_MINUTES` | no | Minutes between inbound ICS feed polls. Default `15`; `0` disables background polling |
| `CALENDAR_ALLOW_PRIVATE_URLS` | no | Allow calendar feeds on private/LAN addresses (self-hosted Nextcloud, Radicale). Default `false` |
| `CALENDAR_ALLOW_INSECURE_HTTP` | no | Allow plain `http://` calendar feed URLs. Default `false` |
| `LOG_LEVEL` | no | API log verbosity: `debug`, `info` (default), `warn`, `error`, `silent` |
| `LOG_FORMAT` | no | API log format: `json` or `pretty` |

An existing CribTracker `.env` can be reused: when `CRIBLIST_MASTER_KEY` /
`CRIBLIST_DATA_DIR` is unset, the code reads the `CRIBTRACKER_MASTER_KEY` /
`CRIBTRACKER_DATA_DIR` spelling instead.

## Development

Requires Node.js 18+.

```bash
npm install          # installs the api and web workspaces
npm run dev          # docker compose up
```

Or run the services directly:

```bash
# terminal 1
cd api && npm run dev

# terminal 2
cd web && npm run dev
```

To seed test data for local development:

```bash
npm run seed:test
```

This creates a test family with credentials:
- **Email:** `test@example.com`
- **Password:** `TestPass123!`

The seeder is idempotent: a redeploy leaves an already-seeded database alone
rather than duplicating records, and deleting the data directory is how you
start over.

### Tests

```bash
npm test             # runs both workspaces
cd api && npm test   # vitest
```

### CI notifications

Every workflow ends in a `notify` job that posts its result to Discord through
`scripts/notify-discord.mjs`: CI, container builds, docs deploys, preview
environments (including the preview URL), and releases.

Set the repository secret `DISCORD_WEBHOOK` to the channel webhook. Without
it the script logs a message and succeeds, so forks and local runs still work;
fork pull requests cannot read the secret and therefore stay quiet.

Releases post to their own channel through the `DISCORD_RELEASES_WEBHOOK`
secret instead, so release traffic is kept out of the general CI channel. That
message is the release itself, not the run: `scripts/notify-release.mjs`
announces the tag and the notes GitHub generated from the merged PRs, so the
channel reads as a changelog. A release that never finished has no notes, so it
falls back to a short failure notice.

## Architecture

- **Backend** — TypeScript + [Hono](https://hono.dev), JWT auth, Zod validation
- **Frontend** — [SvelteKit](https://svelte.dev/docs/kit) + Tailwind
- **Database** — no external database service. SQLCipher-encrypted SQLite via
  `better-sqlite3-multiple-ciphers`, **one file per family** at
  `db/<familyId>.db`, plus a `registry.db` holding only email → family routing
  and instance settings
- **Key derivation** — each family's file is keyed by an HKDF-SHA256 subkey
  derived from `CRIBLIST_MASTER_KEY`. The encrypted file *is* the tenant
  boundary; inside it, `visibility` (`private`/`family`) is the second boundary
- **Deployment** — two containers (`api`, `web`) with data on a volume

```
api/    Hono API, per-family encrypted SQLite
web/    SvelteKit client
docs/   Design + architecture specs
```

The full design — schema, the private/family visibility model, and the mobile
vs. desktop UX — is in
[`docs/architecture-and-ux-spec.md`](docs/architecture-and-ux-spec.md).

## Security notes

If you report a vulnerability, please open a private security advisory rather
than a public issue.

- `CRIBLIST_MASTER_KEY` and `JWT_SECRET` are mandatory everywhere; there is no
  fallback key and no default JWT secret. The API resolves both before it binds
  a port.
- Choose `CRIBLIST_MASTER_KEY` once, before any real data exists. It cannot be
  rotated later: every family's key is derived from it.
- A `private` list is invisible to other family members **in the API** — the
  visibility predicate is applied to every query, not just the UI.
- Uploads (if enabled) are family-scoped and MIME-validated; never trust a
  client-supplied filename or path.

## Contributing

Contributions are welcome. Please read [`AGENTS.md`](AGENTS.md) first — it
documents the design system, the two-list-view UX, the tenant boundary, the
visibility rule, and the key-derivation rules the rest of the codebase depends
on.

## License

[Apache-2.0](LICENSE)
