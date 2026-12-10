---
title: Privacy policy
description: What My CribList stores, where it lives, and every email it can send you. Self-hosting is covered too — if you run it yourself, there is nothing for us to describe.
---

CribList comes in two shapes, and this policy covers both:

- **Self-hosted** — you run the software on your own hardware. Nothing reaches
  us, because there is no "us" in the path. It is covered in
  [Self-hosted: nothing to collect](#self-hosted-nothing-to-collect), which is
  short.
- **My CribList** ([my.criblist.ca](https://my.criblist.ca)) — the hosted
  version, run for you in Canada. The rest of this page is about that.

If anything here is unclear,
[open an issue](https://github.com/stewartshea/criblist/issues) and ask.

## Self-hosted: nothing to collect

If you run CribList yourself, there is no account we hold and no server of ours
that ever sees your data. The app does not phone home: no telemetry, no
analytics, no crash reporting, and no advertising — and none of it is on by
default. It is the same code that runs on My CribList, so an optional anonymous
usage count (see
[My CribList: what we store](#my-criblist-what-we-store)) exists in it, but it is
**off**: nothing leaves your server unless you turn such an option on. Every
list, project, task, label, and comment you create lives in your own database,
on your own hardware.

The only person who can read that data is someone with access to your server and
your `CRIBLIST_MASTER_KEY`. The maintainer of CribList is not one of those
people.

## My CribList: what we store

Running the hosted version means the operator holds a copy of your data, so
here is exactly what that is:

- **Your account** — an email address and a password hash. The password itself
  is never stored.
- **Your household's data** — every list, project, board, task, subtask, label,
  and note, plus who each one is shared with.
- **Very little else.** There is no analytics, no telemetry, no tracking pixels,
  and no advertising, and nothing reports back on its own. If the project ever
  adds an anonymous usage count to My CribList, it will be **opt-in and off by
  default**, will count only (how many households, lists, projects, and tasks),
  will **never** include your content or anything that identifies your household,
  and will be written up here before it ships.

## Where it lives

My CribList runs on hardware in **Canada**, and your data stays there. Each
household lives in its own encrypted SQLite database — a small `registry.db`
for routing, plus one file per household — see the
[security model](./reference/security/) for exactly what is encrypted and what
is not. The short honest version: the databases are encrypted at rest with a key
derived from the host's master key, and the host holds that key, so the operator
of the server can read them.

The one thing that differs from self-hosting: you never hold a copy of the
host's master key, so you cannot take an independent, restorable copy the way
[Self-hosting](./self-host/) insists you do. Backups and restores are the
operator's responsibility here, not yours.

## Every email we can send you

CribList sends email only for these reasons, in either setup:

- **Verifying your email address** when you sign up
- **Resetting your password** when you ask for it
- **A household invitation** — only when someone invites you to theirs
- **A confirmation** if your account is deleted

That is the complete list. **No marketing emails, no newsletters, no "we miss
you" nudges, no product announcements.** With SMTP unconfigured, CribList sends
no email at all.

## What we never do

- **Sell, rent, or share your data** with anyone, for any reason
- **Run ads** or let advertisers anywhere near your lists
- **Track you** — no analytics, no behavioural profiling, no third-party
  cookies
- **Train anything on your data** — your lists are not model food
- **Require third-party accounts** — no "sign in with Google", no social login

## Your data is yours

- **Export everything, any time.** The same export that ships in the
  self-hosted version works in My CribList — see
  [Backup & restore](./guides/backup-and-restore/). You can move to a
  self-hosted install whenever you like.
- **Delete your account** and your household's data goes with it. We will send
  one confirmation email, and then nothing, ever again.

## Agent access and the bridge

Two features involve outbound or third-party traffic, and both are **off until
you turn them on** and go only where you point them:

- The **[MCP agent server](./reference/agent-access/)** lets an AI agent *you*
  run connect to your instance. CribList runs no model. The agent is a client on
  your side; the endpoint is on your server. Whether that agent sends anything
  elsewhere is a property of the agent, not of CribList.
- The **[CribTracker bridge](./reference/architecture/#the-cribtracker-bridge)**
  accepts a signed webhook **from** a sibling CribTracker instance on your
  network. It is one-directional, and CribList never reaches into CribTracker's
  databases.

## This documentation site

The docs are a static site. It has no analytics, no tracking pixels, no
third-party cookies, and no fonts fetched from a CDN — the fonts are
self-hosted, precisely so that reading the documentation does not contact
anyone. The only external links are ordinary links you have to click.

## Who runs this

My CribList is operated by the maintainer of
[stewartshea/criblist](https://github.com/stewartshea/criblist), one person, in
their evenings, alongside its sibling app
[CribTracker](https://github.com/stewartshea/cribtracker). The code is
Apache-2.0 and auditable end to end — if you want to know exactly what the
server does with a request, you can
[read it](https://github.com/stewartshea/criblist).

## Changes to this policy

If this policy ever changes, the change lands in
[this repository](https://github.com/stewartshea/criblist) first, in the open,
before it takes effect. Material changes will be called out on this page — not
quietly edited.

*Last updated: December 2026.*
