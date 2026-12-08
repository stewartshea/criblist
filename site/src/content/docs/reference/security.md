---
title: Security model
description: What CribList encrypts, how visibility is enforced, and the things worth knowing before you deploy.
---

## Reporting a vulnerability

Please open a **private security advisory** rather than a public issue.

<div class="ct-card ct-card--edge" style="margin:1.5rem 0">
	<a href="https://github.com/stewartshea/criblist/security/advisories/new" rel="noopener">Open a private security advisory →</a>
</div>

## The master key

`CRIBLIST_MASTER_KEY` is the root of the whole system, and it is unforgiving in
two directions.

- **It is unrecoverable.** Lose it and every family database is lost, with no
  error to signal it and no recovery path.
- **It cannot be rotated.** Every family key is an HKDF-SHA256 subkey derived
  from it. Change the key and every existing database becomes undecryptable
  immediately.

Choose it once, before real data exists, and back it up **separately from the
data volume**. A copy of the key sitting on the same disk as the data protects
you from nothing.

There is deliberately no default and no fallback key. The API resolves
`CRIBLIST_MASTER_KEY` (or the sibling `CRIBTRACKER_MASTER_KEY`) and `JWT_SECRET`
before binding a port, so a misconfigured process exits rather than serving
traffic under a key that is published in the repository.

## What is encrypted

| Data | At rest |
| --- | --- |
| `registry.db` | SQLCipher, keyed by a `criblist:registry` subkey |
| `db/<familyId>.db` | SQLCipher, keyed by an HKDF subkey **derived from that family id as salt** |
| Session tokens | Signed JWTs, 30-day expiry |
| Agent tokens | Only a SHA-256 hash is stored — never the plaintext |

The encrypted file *is* the tenant boundary. There is no `WHERE family_id = ?`
filter inside a family database because there is no need for one — see
[Architecture → the tenant boundary](./architecture/#the-tenant-boundary-is-a-file).

## What the encryption does not cover

Be clear-eyed about the boundary, because it is a boundary and not a force field.

- **The host is trusted.** CribList assumes the machine it runs on is
  trustworthy and the network in front of it is not. The decrypted database and
  the derived keys exist in the API process's memory while it serves requests;
  anyone with shell access on the host can reach them. It is not hardened
  against a determined attacker who already has root on the box.
- **TLS is your job.** CribList speaks plain HTTP and handles session JWTs. Put
  it behind a proxy that terminates TLS — see
  [Reverse proxy & TLS](../guides/reverse-proxy-and-tls/). Do not expose the API
  port directly to the internet.
- **Backups are only as safe as where you put them.** A volume archive is
  ciphertext; the key is not. Keep them apart.

## The visibility boundary is enforced, not hidden

The most important day-to-day safety property is not the encryption — it is that
a **private** list is invisible to other members **at the API**, not merely
hidden in the UI.

Every read over a visibility-bearing table carries

```sql
WHERE (visibility = 'family' OR owner_user_id = ?)
```

bound to the authenticated `userId` from the verified JWT — never from a body
or query parameter. The same predicate gates writes: mutating a `private` row
you do not own is rejected. It is centralized as `visibilityClause(userId)` so
that adding a route means adding the clause, not hand-rolling a filter.

This is why a new route that forgets the clause is treated as a **data breach**,
not a cosmetic bug. It also applies to the [MCP agent server](./agent-access/):
an agent sees exactly what the account that minted its token can see, and
nothing more.

## Request handling

| Concern | Rule |
| --- | --- |
| `familyId` | Attacker-influenceable and used to build a filesystem path. Must pass `assertFamilyId()` / `^[A-Za-z0-9-]{10,64}$` before touching the filesystem or a SQL string. |
| Authorization | Lives in `authz.ts`, **before** the family database is opened. Not in a query, not after. |
| SQL | Parameterized only. No request-derived string is ever concatenated into SQL. |
| Request bodies | Validated with `zod` before any database access. |
| Ownership | `owner_user_id` is server-derived on create from the JWT `userId`; a caller may only flip a row they own between `private` and `family`. |

## Agent access tokens

**Settings → Agents** mints opaque `cl_…` tokens that connect an AI agent you
run to one family over [MCP](./agent-access/). The registry stores only a
**SHA-256 hash** with the family id and a label — the plaintext is shown once and
never persisted or logged.

A token resolves to exactly one family and one account, so every request opens
only that family's database **and** applies that account's visibility; a tool
cannot widen its scope. Unknown and revoked tokens get the same answer, so there
is nothing to probe. Tokens carry no extra scopes and never expire — revoking is
the control, and access ends at the next request. Requests are rate-limited per
token.

## The CribTracker bridge

The optional `POST /bridge/cribtracker` webhook is authenticated with a shared
HMAC-SHA256 secret (`CRIBLIST_BRIDGE_SECRET`), not a user JWT. It carries a
timestamp inside a five-minute window (replay defense), is idempotent on its
`event_id`, and may only ever target a **shared** list — a private target is
rejected, because a webhook has no `userId` to satisfy the visibility predicate.
With a blank secret the endpoint returns `503`.

## Deployment checklist

- [ ] `CRIBLIST_MASTER_KEY` generated with `openssl rand -hex 32` and backed up
      **off the data volume**
- [ ] `JWT_SECRET` generated independently of the master key
- [ ] `.env` at mode `0600`; never committed
- [ ] `SIGNUP_ENABLED=false` once the household is invited
- [ ] `ADMIN_EMAIL` set, so admin is not whoever registers first
- [ ] `PUBLIC_URL` set to the real public origin, not `localhost`
- [ ] `ALLOWED_HOSTS` set to the public hostname if behind a proxy
- [ ] TLS terminated in front of CribList
- [ ] Port `3010` not exposed to the internet — single-origin setup, or bind to
      `127.0.0.1`
- [ ] Automated volume backups running, with the key stored separately
- [ ] A restore has been **tested**, not merely written

## Threat model in one paragraph

CribList assumes the host it runs on is trustworthy and the network in front of
it is not. It encrypts a household's lists at rest with a key the operator
controls, keeps each family in its own file, and treats authorization as a
property of *which file gets opened* plus a visibility predicate applied to
every query. It does not attempt to be hardened against an attacker with shell
access on the host. A VPN is a better front door than a hardening exercise.

## License

[Apache-2.0](https://github.com/stewartshea/criblist/blob/main/LICENSE).
