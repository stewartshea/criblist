---
title: Privacy policy
description: CribList is self-hosted software with no hosted service, no telemetry, and nothing that reports back. This page is short because there is very little to say.
---

CribList is **self-hosted software**. There is no hosted CribList service, no
account we hold, and no server of ours that ever sees your data. This policy is
short, because there is very little to describe.

## What we collect

**Nothing.** CribList does not phone home. There is no telemetry, no analytics,
no crash reporting, and no advertising — not even opt-in, because there is no
code path that would send anything anywhere. Every list, project, task, label,
and comment you create lives in your own database, on your own hardware.

If you can read this page, you are reading the documentation site (see below),
not the app. The app talks only to the server **you** run.

## Where your data lives

On **your** machine, in `registry.db` and a per-family database under
`db/<familyId>.db`, on the volume you mounted. Each family's database is
encrypted at rest with a key derived from your `CRIBLIST_MASTER_KEY`. What is
and isn't encrypted is spelled out in the
[security model →](reference/security/).

The only person who can read that data is someone with access to your server and
your master key. The maintainer of CribList is not one of those people.

## Emails

CribList has no mail service of its own. If your operator configures SMTP, the
app can send — and only ever send — your household's own:

- **Account verification** when someone signs up
- **A password reset** when it is asked for
- **A family invitation** when someone you know invites you

There is no marketing, no newsletter, and no product announcement. With SMTP
unconfigured, CribList sends no email at all.

## Agent access and the bridge

Two features involve outbound or third-party traffic, and both are **off until
you turn them on** and go only where you point them:

- The **[MCP agent server](reference/agent-access/)** lets an AI agent *you*
  run connect to your instance. CribList runs no model. The agent is a client on
  your side; the endpoint is on your server. Whether that agent sends anything
  elsewhere is a property of the agent, not of CribList.
- The **[CribTracker bridge](reference/architecture/#the-cribtracker-bridge)**
  accepts a signed webhook **from** a sibling CribTracker instance on your
  network. It is one-directional, and CribList never reaches into CribTracker's
  databases.

## This documentation site

The docs are a static site. It has no analytics, no tracking pixels, no
third-party cookies, and no fonts fetched from a CDN — the fonts are
self-hosted, precisely so that reading the documentation does not contact
anyone. The only external links are ordinary links you have to click.

## Who runs this

CribList is maintained by the author of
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
