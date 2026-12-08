---
title: Backup & restore
description: Back up the CribList data volume and the master key, and restore from either.
---

A CribList backup is **two things**, and they are useless apart:

1. The data volume — `registry.db` and `db/<familyId>.db`
2. The `CRIBLIST_MASTER_KEY` that keys it

The volume alone is ciphertext. The key alone is nothing. A backup of one
without the other is not a backup.

## 1. Back up the master key

```bash
grep CRIBLIST_MASTER_KEY /path/to/criblist/.env
```

Copy that value into a password manager, or somewhere with its own backup. Get
it out of the server now, while you are still reading.

`CRIBLIST_MASTER_KEY` is the current name; a shared CribTracker install may still
carry `CRIBTRACKER_MASTER_KEY`, and the server accepts either.

:::danger[This key cannot be rotated]
Every family database is keyed by an HKDF-SHA256 subkey derived from
`CRIBLIST_MASTER_KEY`, with the family id as salt. Change the key and every
existing database becomes undecryptable — immediately, silently, with no
migration path and no error. Only a matching key *and* a matching data volume
will ever open them again.

Choose it once, before real data exists, and never rotate it.
:::

## 2. Back up the data volume

Data lives at `/data` inside the API container. What follows depends on whether
you used a named volume or a host bind mount.

### Named volume

```bash
docker run --rm \
  -v criblist-data:/data:ro \
  -v "$PWD":/backup \
  alpine tar czf /backup/criblist-data-$(date +%F).tgz -C /data .
```

The `:ro` read-only mount is deliberate — a backup tool should not be able to
write to the thing it is copying.

### Bind mount (development stack, `./data`)

```bash
tar czf ~/criblist-data-$(date +%F).tgz -C ./data .
```

### Kubernetes

```bash
kubectl -n criblist exec deploy/criblist -- tar czf - -C /data . > criblist-data-$(date +%F).tgz
```

## Automate it

A daily `cron` entry beats remembering to do it. Back up both the volume and the
key on a schedule, and **keep the key backup somewhere the volume backup cannot
reach.**

```bash
#!/usr/bin/env bash
# /opt/criblist/backup.sh — run daily from cron
set -euo pipefail
DEST="${CRIBLIST_BACKUP_DIR:-/var/backups/criblist}"
STAMP="$(date +%F)"
mkdir -p "$DEST"

docker run --rm \
  -v criblist-data:/data:ro \
  -v "$DEST":/backup \
  alpine tar czf "/backup/criblist-data-$STAMP.tgz" -C /data .

# prune anything older than 30 days
find "$DEST" -name 'criblist-data-*.tgz' -mtime +30 -delete
```

```text
17 4 * * * /opt/criblist/backup.sh
```

:::tip[Test the restore]
A backup you have never restored from is a hypothesis. Once, on a throwaway
machine, run the restore below and confirm a list appears.
:::

## Restore

### The whole volume

```bash
# stop first, so nothing writes mid-restore
docker compose down

docker run --rm \
  -v criblist-data:/data \
  -v "$PWD":/backup \
  alpine sh -c 'rm -rf /data/* && tar xzf /backup/criblist-data-2026-01-14.tgz -C /data'

docker compose up -d
```

### The right key

The API must be started with the same `CRIBLIST_MASTER_KEY` the backup was taken
under. Put it in `.env` **before** `docker compose up -d`, or every family
database will fail to open.

```bash
# sanity check the key format before starting: 64 hex characters
grep -E '^CRIBLIST_MASTER_KEY=[0-9a-f]{64}$' .env
```

## Export a single family

Per-family JSON export is a separate mechanism from the volume backup, and it
answers a different question: *how do I move one family off this instance?*

`GET /families/:id/export` and `POST /families/:id/restore` are owner- or
admin-gated, and a family can also export from **Settings → Data**.

Worth knowing: a non-owner's export is filtered to
`visibility = 'family' OR owner_user_id = ?` for that caller, so a private list
you do not own never appears in someone else's export.

The JSON export is **not** the same protection as the encrypted volume. It is
readable data. Treat it as you would any private household information.

## Start clean

To throw away all state and begin again, reset the storage layer. **Swapping
images alone never clears data** — the volume is what holds it.

```bash
# named volume
docker compose down -v

# bind mount
docker compose down && rm -rf ./data
```

## Also consider

- **The bridge is one-directional.** A CribTracker instance can push low-stock
  and due-maintenance events into CribList, but CribList never reaches into
  CribTracker's databases — so the two backups stay independent. See
  [Architecture → the bridge](../reference/architecture/#the-cribtracker-bridge).
- **Blobs and attachments.** If a future release adds file attachments, they
  live in the same `/data` volume, so archiving the volume keeps them together.
