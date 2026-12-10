---
title: Configuration
description: Every CribList environment variable, when it is required, and what breaks without it.
---

## Required in production

Both of these have **no defaults, deliberately**. The API resolves them before
it binds a port, so a misconfigured process exits rather than serving traffic
with a well-known key.

| Variable | Purpose |
| --- | --- |
| `CRIBLIST_MASTER_KEY` | Hex secret that keys every per-family database. `openssl rand -hex 32` |
| `JWT_SECRET` | Signs session JWTs |

:::note[Sibling convenience: CribTracker names still work]
Every `CRIBLIST_*` variable falls back to its CribTracker spelling when the
CribList name is unset — `CRIBTRACKER_MASTER_KEY` and `CRIBTRACKER_DATA_DIR` — so
a shared `.env` from a sibling install keeps working without edits. When both
are set, the `CRIBLIST_*` value wins. New deployments should use the
`CRIBLIST_*` names below.
:::

A blank value counts as missing. Under Compose you see this at variable
interpolation time, before any container starts:

```
error while interpolating services.api.environment.[]:
required variable CRIBLIST_MASTER_KEY is missing a value
```

:::danger[`CRIBLIST_MASTER_KEY` is unrecoverable and unrotatable]
Every family database is keyed by an HKDF-SHA256 subkey derived from it, with
the family id as salt and `criblist:db` as info. Losing the key loses every
family's data, with no error to signal it. Changing it later has the same
effect. See [Security model](./security/#the-master-key).
:::

## Data

| Variable | Default | Purpose |
| --- | --- | --- |
| `CRIBLIST_DATA_DIR` | `/data` in Compose, `./data` locally | Root holding `registry.db` and `db/<familyId>.db` |

## Networking

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3010` | API port. CribTracker uses `3000`, so the two can share a host. |
| `WEB_PORT` | `3011` | Web server port. CribTracker uses `3001`. |
| `API_PROXY_TARGET` | `http://api:3010` | Where the web service forwards `/api` |
| `PUBLIC_API_URL` | *(empty — same origin)* | Explicit API origin the browser uses. Leave empty unless the API is cross-origin. |
| `ALLOWED_HOSTS` | `localhost` | Comma-separated hostnames the web server answers to. Bare IPs are always allowed. |
| `FRONTEND_URL` | `http://localhost:3011` | Web origin, used as a fallback for `PUBLIC_URL` |

The browser talks to the API **same-origin at `/api/v1`**, so the normal setup
involves no CORS at all. `PUBLIC_API_URL` only matters when the API genuinely
lives on a different origin.

## Accounts and email

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_EMAIL` | *(empty)* | Platform admin email. Promoted on register/login and at boot. Empty means the first registered user becomes admin. |
| `SIGNUP_ENABLED` | *(empty — allowed)* | `false` blocks registration and is authoritative over the Admin toggle. |
| `PUBLIC_URL` | `FRONTEND_URL` | Origin used in verification and password-reset emails. **Must be public, not `localhost`.** |

:::caution[`PUBLIC_URL` behind a reverse proxy]
Verification and reset links are built from this. Left at `localhost`, your
household receives a link that only resolves on the server itself. Set it to
your public origin: `https://criblist.example.com`.
:::

## Outbound email (SMTP)

CribList sends family invitations, email verification, and password-reset mail
when SMTP is configured. These variables **seed** the stored settings on first
boot (and act as a fallback while none are saved); once an admin saves SMTP from
the Platform Admin panel, the stored values win and the environment variables are
ignored. Configure SMTP from the app if you prefer — the variables are optional.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SMTP_HOST` | *(empty)* | SMTP server hostname, e.g. `smtp.example.com` |
| `SMTP_PORT` | `587` | SMTP port. `465` uses implicit TLS. |
| `SMTP_USER` | *(empty)* | SMTP username, when the server requires auth |
| `SMTP_PASS` | *(empty)* | SMTP password, stored encrypted at rest by SQLCipher |
| `SMTP_FROM` | `CribList <criblist@HOST>` | From header. Bare address or `Name <addr@example.com>`. |

## CribTracker bridge

| Variable | Default | Purpose |
| --- | --- | --- |
| `CRIBLIST_BRIDGE_SECRET` | *(empty — disabled)* | Shared HMAC secret for `POST /bridge/cribtracker`. Blank returns `503` and the bridge is off. |

The bridge is one-directional (CribTracker → CribList) and may only target a
**shared** list — never a private one. See
[Architecture → the bridge](./architecture/#the-cribtracker-bridge).

## Calendars

Calendar sync is optional and off until someone connects a feed — there is
nothing to configure to use CribList without it. These variables tune it for a
self-hosted instance and can be left unset.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CALENDAR_SYNC_INTERVAL_MINUTES` | `15` | How often every connected inbound ICS feed is polled, in minutes. Minimum `5`; `0` disables background polling, so feeds refresh only on demand. |
| `CALENDAR_ALLOW_PRIVATE_URLS` | `false` | Allow feeds whose hostname resolves to a private, loopback, link-local, or CGNAT address. Opt-in for a LAN Nextcloud, Radicale, or other self-hosted calendar server. |
| `CALENDAR_ALLOW_INSECURE_HTTP` | `false` | Allow plain `http://` feed URLs. Off by default; `https://` and `webcal://` are always accepted. |

:::caution[Inbound feed URLs are user-supplied, so they are fetched carefully]
CribList fetches the calendar URLs people paste in, and defends against
**server-side request forgery (SSRF)** by default: it validates the scheme and
resolves the hostname before each request, blocking loopback, RFC 1918 private,
link-local and cloud-metadata, CGNAT, and their IPv6 equivalents, then re-checks
the same rules on every redirect hop. `CALENDAR_ALLOW_PRIVATE_URLS` and
`CALENDAR_ALLOW_INSECURE_HTTP` deliberately widen that guard, so enable them only
when CribList is pointing at a calendar server you run and trust.
:::

## Logging

Everything the API logs goes to stdout, one object per line, so
`docker compose logs -f api` and any log shipper can read it.

| Variable | Default | Purpose |
| --- | --- | --- |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, or `silent`. `debug` is very noisy. |
| `LOG_FORMAT` | *(auto)* | `json` or `pretty`. Left unset, the API picks `pretty` on a terminal and `json` on a pipe — which is what containers produce. |

## A complete `.env`

```bash
# --- required ---
CRIBLIST_MASTER_KEY=…          # openssl rand -hex 32
JWT_SECRET=…                   # openssl rand -hex 32

# --- data ---
CRIBLIST_DATA_DIR=./data

# --- ports (3010/3011 so a sibling CribTracker keeps 3000/3001) ---
PORT=3010
WEB_PORT=3011

# --- networking (single-origin behind a proxy) ---
API_PROXY_TARGET=http://localhost:3010
FRONTEND_URL=http://localhost:3011
ALLOWED_HOSTS=criblist.example.com

# --- accounts and email ---
ADMIN_EMAIL=you@example.com
SIGNUP_ENABLED=false
PUBLIC_URL=https://criblist.example.com

# --- optional: outbound email (blank configures it from the Admin panel) ---
# SMTP_HOST=smtp.example.com
# SMTP_PORT=587
# SMTP_USER=
# SMTP_PASS=
# SMTP_FROM=CribList <no-reply@example.com>

# --- optional: CribTracker bridge (blank disables it) ---
# CRIBLIST_BRIDGE_SECRET=

# --- optional: calendars (unset uses the defaults above) ---
# CALENDAR_SYNC_INTERVAL_MINUTES=15
# CALENDAR_ALLOW_PRIVATE_URLS=false
# CALENDAR_ALLOW_INSECURE_HTTP=false

# --- logging ---
LOG_LEVEL=info
```

Generate the two secrets with:

```bash
./scripts/init-env.sh          # writes .env at mode 0600, refuses to overwrite
```

## How secrets are handled

- Both required secrets are read from the environment. Neither is ever given a
  fallback, logged, or returned by a route.
- Family subkeys are derived with HKDF-SHA256 and never reused across families
  or purposes. Salt is the family id; info is `criblist:db`. The registry
  database uses `criblist:registry` as both salt and info.
- `scripts/init-env.sh` writes the `.env` at mode `0600` and exits if the file
  already exists, so a re-run cannot destroy the only copy of your key.

## Where this is validated

`AGENTS.md` in the repository root documents the tenant boundary, the visibility
rule, and the key-derivation rules the rest of the codebase depends on. Read it
before touching `db-core.ts` or the namespace layer — the derivation is part of
the data format, and the two `deriveKey()` call sites must stay identical to
each other or a database will open on one path and fail to decrypt on the other.
