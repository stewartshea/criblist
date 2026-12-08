---
title: Containers & volumes
description: What lives inside each image, and where the data actually is.
---

## Two images

| Image | Base | Exposes | Starts |
| --- | --- | --- | --- |
| `api` | Node 22 Alpine | `3010` | `npm start` |
| `web` | Node 22 Alpine | `3011` | `node build` |

The `web` image builds the SvelteKit app during the image build and runs
`node build` as its production entrypoint. Its `hooks.server.ts` proxies `/api`
to the API service, which keeps the browser same-origin — so there is no CORS
configuration anywhere in the stack.

The two ports are deliberately **not** CribTracker's `3000`/`3001`, so the
sibling apps can run side by side on one host.

## Databases are never in an image

The API reads and writes SQLCipher-encrypted files under `/data` on a **mounted
volume**. Image builds and pulls therefore never carry database state with them
— pulling a new tag cannot clobber your data, which is exactly what makes
`docker compose up -d` a safe upgrade.

```
/data
├── registry.db            # email → family routing, app settings, agent tokens
└── db/<familyId>.db        # one encrypted file per family
```

`api/Dockerfile` copies only source (`src`, `tsconfig.json`, manifests) and
never `data/` or any `*.db`.

## Build hygiene

A root `.dockerignore` excludes `data/`, `**/*.db*`, `node_modules/`, `.git/`
and `.env*` from every build context. Local development data cannot reach a
build daemon or be baked into an image, regardless of which Compose file or
`docker build` invocation you use.

Both images install from **one root lockfile**: each Dockerfile copies
`package.json` and `package-lock.json`, then runs `npm ci --workspace api` or
`npm ci --workspace web`, so the image is built from the same resolved tree CI
tests.

## The Compose files

| File | Data location | Use |
| --- | --- | --- |
| `docker-compose.yml` (root) | `./data` bind mount | Development — data as plain, inspectable host files |
| `deploy/docker-compose/docker-compose.yml` | `criblist-data` named volume | Single-host deployment |

The root file bind-mounts the host folder so the databases live as ordinary
files you can inspect and back up with `tar`. A production file uses a named
volume, which needs a `docker run --rm -v …` incantation to archive.

Both require `CRIBLIST_MASTER_KEY` (or the sibling `CRIBTRACKER_MASTER_KEY`) and
`JWT_SECRET`; the Compose interpolation enforces it so it fails before building
anything.

## Starting from clean state

To discard everything and begin again, reset the storage layer.

```bash
# named volume
docker compose down -v

# bind mount
docker compose down && rm -rf ./data
```

:::caution[Swapping images never clears data]
Changing tags, rebuilding, or `docker compose pull` all leave `/data` intact.
That is the intended property — but it also means "I updated and my old data is
still there" is not a bug. The volume is what holds state.
:::

## Published images

CI publishes to GHCR for releases, merges to `main`, and pull requests:

| Tag | Published when | Pinned or floating |
| --- | --- | --- |
| `v<date>` | A release is cut from `main` | Pinned — use this |
| `latest` | A release is cut | Floating — moves to the newest release |
| `main` | A merge lands on `main` | Floating — unreleased code |
| `sha-<commit>` | Every build | Pinned — one commit, exactly |
| `dev` | A pull request is pushed to | Floating — newest PR build |

```text
ghcr.io/stewartshea/criblist/{api,web}:v2026.12.07
ghcr.io/stewartshea/criblist/{api,web}:latest
ghcr.io/stewartshea/criblist/{api,web}:main
ghcr.io/stewartshea/criblist/{api,web}:sha-<commit>
ghcr.io/stewartshea/criblist/{api,web}:dev
```

Deployments should pin a `v<date>` tag: a floating tag is resolved when a pod is
created, so it does not roll anything on its own.

`dev` builds a pull request so it can be tried before it merges. There is one
`dev` tag per service, shared by every open pull request, so the most recent
build wins; use the `sha-<commit>` tag to say which commit you actually pulled.

Per-commit tags are what make rolling back an upgrade pin to exactly the commit
that was running before, rather than to a vague "previous release".

## Running beside CribTracker

CribList is built to sit next to its sibling app on one host:

| App | API | Web | GHCR image base |
| --- | --- | --- | --- |
| CribTracker | `3000` | `3001` | `ghcr.io/stewartshea/cribtracker` |
| **CribList** | **`3010`** | **`3011`** | `ghcr.io/stewartshea/criblist` |

The port defaults never collide, and the sidebar links the two projects so a
household can find the other app. The only coupling between them is the optional
[`POST /bridge/cribtracker`](./architecture/#the-cribtracker-bridge)
webhook, which a webhook can only point at a shared list.
