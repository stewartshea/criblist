---
title: Installation
description: Get CribList running locally or on a server with Docker Compose.
---

CribList ships as **two containers** — `api` and `web` — plus a data volume.
There is no external database service to install, and no third-party account
or API key to set up before you start.

## Requirements

- **Docker** with Compose v2 (`docker compose`, not `docker-compose`)
- Node.js 22+ — only if you plan to run the services outside containers
- Roughly 1 GB of free disk for the images, plus whatever your lists need

You do not need a domain, a public IP, or a TLS certificate to get started.
Everything below runs on `localhost`.

## Local development

This is the shortest path to a working instance, and it is also the
configuration to copy when you move to a server.

```bash
git clone https://github.com/stewartshea/criblist.git
cd criblist
./scripts/init-env.sh   # writes .env with freshly generated secrets
docker compose up -d
```

`init-env.sh` generates a `CRIBLIST_MASTER_KEY` and a `JWT_SECRET`, writes them
into a `.env` at mode `0600`, and **refuses to overwrite an existing `.env`**.
That refusal is on purpose — the master key cannot be rotated once family
databases exist, and an accidental overwrite would destroy your only copy.

Then open:

- <http://localhost:3011> — the web client
- <http://localhost:3010/health> — API health check

:::caution[Do not skip `init-env.sh`]
`cp .env.example .env` on its own is not enough. A blank value counts as
missing, and Compose fails during variable interpolation before any container
starts:

```
error while interpolating services.api.environment.[]:
required variable CRIBLIST_MASTER_KEY is missing a value
```

That is the intended failure mode, not a bug — see
[the master key](../reference/security/#the-master-key).
:::

## Sitting beside CribTracker

CribList is a sibling app to [CribTracker](https://github.com/stewartshea/cribtracker)
and is designed to run on the same host. It therefore binds **different ports by
default**, so the two never collide:

| App | API | Web |
| --- | --- | --- |
| CribTracker | `3000` | `3001` |
| **CribList** | **`3010`** | **`3011`** |

Both ports are overridable — `PORT` and `WEB_PORT`. A shared `.env` can even be
reused: when `CRIBLIST_MASTER_KEY` or `CRIBLIST_DATA_DIR` is unset, the API reads
the `CRIBTRACKER_MASTER_KEY` / `CRIBTRACKER_DATA_DIR` spelling instead. Keep them
separate if you want the two instances to be independently recoverable.

## Single-host server

For a server, keep data on a named volume rather than a host bind mount. The
root Compose file is set up for development; a production-shaped file keeps the
`api` and `web` services the same but stores data on a volume.

```bash
# from the repository root
./scripts/init-env.sh            # or: openssl rand -hex 32, twice
docker compose up -d --build
```

Difference from the development defaults:

- Data lives on a mounted volume at `/data`
- `CRIBLIST_MASTER_KEY` and `JWT_SECRET` are both mandatory, and Compose fails
  fast if either is unset
- The API has a `/health` healthcheck; both services `restart: unless-stopped`

## Prebuilt images

CI publishes an image pair per release, tagged `v<date>` (for example
`v2026.12.07`). `:latest` moves to the newest release, and `:main` follows
unreleased merges. To pull instead of building:

```bash
echo "$CR_PAT" | docker login ghcr.io -u stewartshea --password-stdin
```

Then swap the `build:` / `image:` blocks in the Compose file, pinning a release:

```yaml
api:
  image: ghcr.io/stewartshea/criblist/api:v2026.12.07
web:
  image: ghcr.io/stewartshea/criblist/web:v2026.12.07
```

Pin a release tag rather than `:latest`. Per-commit tags (`sha-<commit>`) are
available when you need to pin to an exact commit or roll back. See
[Containers & volumes →](../reference/containers/).

## What runs where

| Service | Port | Holds |
| --- | --- | --- |
| `api` | `3010` | Reads and writes the encrypted databases under `/data` |
| `web` | `3011` | SvelteKit client; proxies `/api` to the API service |
| volume | `/data` | `registry.db`, `db/<familyId>.db` |

The databases are **not** part of any image, so image builds and pulls never
carry database state with them. A root `.dockerignore` also excludes `data/`,
`**/*.db*`, `node_modules/`, `.git/` and `.env*` from every build context, so
local dev data cannot be baked into an image regardless of which Compose file or
`docker build` invocation you use.

## Running outside Docker

Useful for development; not recommended for a real household's data.

```bash
npm install          # installs the api and web workspaces

# terminal 1
cd api && npm run dev

# terminal 2
cd web && npm run dev
```

`npm run db:init` creates the registry database. Per-family databases are
created on first access.

## Next

- [First run](./first-run/) — create the first account, add a list, invite the household
- [Configuration](../reference/configuration/) — every environment variable
- [Reverse proxy & TLS](../guides/reverse-proxy-and-tls/) — putting it behind a domain
