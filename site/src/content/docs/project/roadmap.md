---
title: Roadmap
description: What is planned for CribList, and what is deliberately not.
---

## Where this is going

CribList is one half of a pair. **CribTracker** is the care **log** — feeds,
diapers, sleep, growth, inventory, home maintenance. **CribList** is the list &
board app: the verbs are different (*plan* what is next, not *record* what
happened), the shapes are different (projects, lists, columns, tasks), and the
two are designed to run side by side on one host.

The direction is to make the pair feel like two rooms in one house, without
merging their data: the same sign-in, the same theme engine, the same
encryption model, and a single, one-way bridge that turns a CribTracker event
("the furnace filter is due", "the diapers are running low") into a list item.
CribList stays the app you open to decide what to do about it.

It is built in the open, in the same spirit as its sibling. If that direction is
wrong for your household, [open an issue](https://github.com/stewartshea/criblist/issues)
— the ordering responds to what people actually hit.

## Planned

- **A recurrence engine.** Repeat rules on tasks ("water the plants every 3
  days", "bins out on Tuesday") with honest next-occurrence math, so a chore
  list stops being a thing you re-type every week.
- **Best-effort natural-language quick-add.** Parse "milk tomorrow" or "pay rent
  on the 1st" into a due date on the way into the quick-add box — a convenience
  over the structured form, never a replacement for it.
- **A shared `@crib/*` package.** The theme tokens and the base design system
  are currently duplicated between CribList and CribTracker by design (the two
  are siblings, not a monorepo). A small shared package would keep the 16
  presets from drifting, without coupling the two releases.
- **More bridge events.** `low_stock` and `maintenance_due` are the first two.
  Vaccination-due and appointment-soon are the obvious next candidates — still
  one-directional, and still targetable only at a shared list.
- **Recurring board maintenance tools.** A "stale cards" view, so a long-lived
  board does not quietly accumulate things nobody will do.

## Deliberately not planned

Worth being explicit, because "no" is easier to respect when it is written down.

| Not doing | Why |
| --- | --- |
| **Silent telemetry or analytics** | Nothing reports home by default in either setup — a household list app that phones home is a surveillance tool. If the hosted service ever counts usage, it is **opt-in and off unless you enable it**, it counts only (how many lists, projects, and tasks), and it never includes your content. |
| **A real-time multiplayer sync engine** | CribList is a household list app, not a shared-document editor. The offline outbox covers the common disconnected case honestly instead of pretending to be operational-transform. |
| **Third-party accounts or social login** | More external dependencies, and more ways a household's data reaches a server that is not yours. An email and a password is the whole account. |
| **A closed or paid build** | There *is* a hosted service — [My CribList](../my-criblist/) — but it is the **same Apache-2.0 code** run for you in Canada, and it is free. No feature is withheld from it, and none is withheld from self-hosting. What will not exist is a proprietary build or a paywalled feature. |
| **A model inside CribList** | The [MCP server](../reference/agent-access/) lets an agent *you* run read and write through CribList. CribList itself runs no model, generates no summaries, and does nothing when no agent is attached. |

## Shipped

The current feature set is in [Features →](../features/), and every release is
written up in [What's new →](../whats-new/) — assembled from the project's
[GitHub releases](https://github.com/stewartshea/criblist/releases) at build
time.

## Have a say

The roadmap reflects one person's evenings. If something here is wrong for your
household, [open an issue](https://github.com/stewartshea/criblist/issues) — the
ordering responds to what people actually hit, and a concrete use case moves
further than enthusiasm.
