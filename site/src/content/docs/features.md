---
title: Features
description: What CribList actually does — lists, boards, smart views, private and shared spaces, themes, offline sync, and the MCP agent server.
---

CribList is a private home for the lists and projects a household actually
keeps: groceries and the hardware-store run, chores, packing, gift ideas, and
the bigger shared efforts — the move, the renovation, the trip — that need more
than a checkbox.

It is the sibling app to [CribTracker](https://github.com/stewartshea/cribtracker).
CribTracker is the care log; CribList is the list and board app. They share a
design language and a per-family encryption model, and they are built to run
side by side.

This page describes what is in the app today. [First run →](getting-started/first-run/)
gets you to a signed-in instance; [User guide →](guides/user-guide/) walks
through day-to-day use.

## The feel is the point

Fast, low-friction checklists for everyday errands — a quick-add box, one
satisfying tap to check something off, a star that means something, and done
items out of your way — paired with visual drag-and-drop boards when a project
needs stages, labels, due dates, checklists, and assignees. Same data, two ways
to see it, switched on desktop with one compact `[ List | Board ]` toggle.

## Two views, one list

Every list and project can be viewed as a simple checklist on any device, or
switched to a full-width Kanban board on desktop.

### List view

The fast path, and the default on mobile:

- A **quick-add box pinned at the top** — type a title, press Enter, keep
  typing. No modal for the common case, and it works offline.
- Tasks **grouped by section** (or board column) when the list has them, and a
  flat list otherwise. Completed items never interleave with open ones.
- A **satisfying one-tap checkbox** on the left — the row's primary action, big
  enough to hit without aiming — and a **star (`★`) toggle on the right** that
  moves the item into Starred immediately, with no confirm.
- **Due-date and subtask-count pills** on the row (`Tomorrow`, `2/5`).
- A **collapsible "Completed" drawer** at the bottom — collapsed by default,
  expanding to show done items with an inline "clear completed".

### Board view

The planning path on desktop browsers:

- **Horizontal-scrolling columns** with **draggable cards** between them, plus
  an **expand-width toggle** so wide boards can use the full browser window.
- **Rearrange columns** by dragging their handle, or from the column menu — and
  **add a column** to the left or right of any existing one, so a new stage can
  sit earlier in the flow instead of only at the far right.
- A **column quick-add** at the foot of each lane, **label color bars** drawn
  from theme tokens, **due badges**, **checklist progress bars**, and
  **assignee avatar pills**.
- On **mobile**, projects automatically show as clean column-grouped lists so
  phones never fight horizontal dragging.

Tapping a card or a row opens the same task drawer, whether you are in List or
Board view.

## Smart Views

Five views cut across every list so what matters surfaces without you digging
for it. They are the same rows with one more predicate — not a separate store —
so they can never fall out of sync with the lists themselves.

| Smart View | What it answers |
| --- | --- |
| **My Day** | The handful of things you chose to focus on today, across every list. |
| **Starred** | The `★` items — the "keep an eye on this" set, wherever they live. |
| **Inbox** | Everything you quick-added, before it has found a home. |
| **Assigned** | Tasks assigned to you, pulled out of every shared list. |
| **Upcoming** | Tasks with a due date, soonest first — what is coming. |

On a phone the five pillars are **My Day**, **Lists**, **Projects**,
**Private**, and **Shared**, so the two spaces and the two containers are always
one tap away.

## Private and Family spaces

Every project, list, and standalone task carries a **visibility**:

- **`private`** — visible only to you.
- **`family`** — visible to every member of the household.

The important part is that this is enforced in the **API**, not merely hidden in
the UI. A private list is strictly invisible to other family members — it cannot
leak through a join, a count, a search, or a bulk export. The client's
lock/people badge reflects exactly what the server enforces; if the two ever
disagreed, the API is right.

Creating defaults to **private** (the safe choice), with a one-tap "Share with
family" on the task drawer. See the
[security model →](reference/security/) for how visibility and the encrypted
per-family database fit together.

## Tasks: labels, dates, checklists, assignees

- **Subtasks are checklists** with a `2/5` count pill on the row and a filled
  **progress bar** on the board card. (Nesting a task under a task is
  deliberately unsupported — a checklist is the shape that scales.)
- **Labels** are per-list, colored from theme tokens so they stay legible in
  every preset, and assigned many-to-many.
- **Due dates** power **Upcoming** and the "soonest first" ordering.
- **Assignees** are household members, which is what makes **Assigned** useful.
- **Notes and comments** live on the task drawer.

## 16-preset theme engine

CribList ships the same theme engine as CribTracker: **8 palettes × light/dark =
16 presets**, plus a custom theme editor. The palettes are **crib**, **forest**,
**sage**, **slate**, **espresso**, **terracotta**, **ocean**, and **blush**, and
the default is **crib**, derived from the CribList mark.

Every color in the app is a semantic token (`bg-surface`, `text-ink`,
`bg-primary`, `border-line`, and so on) rather than a hardcoded value, which is
why a theme change repaints the whole UI — including board label colors — at
once. Your choice is applied before the page renders, so there is no flash of
the default palette on load.

## Offline outbox

A quick-add or a check-off made without a connection is queued on the device,
under the `criblist.outbox` key, and replayed when connectivity returns. The
queue flushes when the app mounts and every 60 seconds, and is capped to the
most recent 200 entries so it cannot grow without bound. This is what makes
logging work in a basement, a parking garage, or a plane that is still taxiing.

## Multi-caregiver, one household

Several people can work from the same family. Each family has **owner**,
**admin**, and **member** roles; inviting someone by email adds them to the same
household, where they see every **family** list and only their own **private**
ones.

:::note[Roles govern administration; visibility governs content]
An owner can manage members and export the family's data, but an owner does
**not** automatically see a member's **private** lists through the normal API.
The two are orthogonal on purpose.
:::

## Agent access (MCP)

CribList can hand its own operations to an AI agent you run, over the **Model
Context Protocol**, so the agent can answer "what's on the Groceries list?" or
add three tasks at once — without CribList running a model of its own.

Under **Settings → Agents** you mint an opaque token (shown once, stored only as
a hash, revocable at any time) and paste the generated config into your client.
Every tool is a thin shell over a route the app already has, and every call is
scoped to your family's database **and to the visibility you are allowed to
see**, so an agent can never read a private list it does not own. There is no
delete tool; deletes are out of scope for the agent surface.

See [Agent access (MCP) →](reference/agent-access/) for the endpoint, the
config, and the tool list.

## Shared calendar & ICS sync

Calendars rarely live in one app, so CribList speaks the one standard every app
already understands: **iCalendar (`.ics`)**. No OAuth app to register, no cloud
console setup, and no third party in the middle — the feeds live inside your
family's own encrypted database.

- **Inbound ICS aggregation** — paste any `.ics` or `webcal://` link (Google
  Calendar's secret address, a published Outlook.com calendar, an iCloud public
  calendar, or a school or sports feed) and its events appear on a single shared
  calendar. Each feed carries a **share mode**: **Private** (only you), **Busy
  only** (the household sees free/busy times, with titles, locations, and
  descriptions stripped in the API — the right default for work calendars), or
  **Family** (full details). Your secret ICS URL is encrypted at rest and never
  shown to other members.
- **Outbound `.ics` task feeds** — generate a secret, revocable subscription
  link and subscribe to it from Google Calendar, Outlook.com, or Apple Calendar,
  so the tasks due in CribList show up where you already look. Scope it to all
  your visible tasks, family shared tasks only, or just what is assigned to you.
- **A shared Calendar view** — every visible family feed and every due task on
  one surface, in **Month**, **Week**, or **Agenda** layout, with an **Open days**
  highlight for spotting the days nobody is busy.
- **Due-date availability hints** — the task drawer's due-date picker shows the
  household's free/busy state for the selected day and a mini-month you can pick
  a free date from, without ever exposing a private calendar's titles.

Calendar events pulled in from outside are **read-only** in CribList, and sync is
periodic rather than instant; see [Calendars →](guides/calendars/) for setup, the
share modes, and honest refresh-timing expectations.

## Themes, roles, and the rest

- **Export / restore** — move a whole family's dataset as JSON, owner/admin
  gated. See [Backup & restore →](guides/backup-and-restore/).
- **CribTracker bridge** (optional) — turn a sibling CribTracker instance's
  low-stock and due-maintenance events into CribList tasks in a shared list.
  Off by default, one-directional, and family-target-only.
- **Import** — bring lists in from a CribTracker export.

## What it deliberately does not do

- **No telemetry, and no analytics.** CribList does not phone home, and nothing
  reports back by default. If the hosted service ever counts usage, it is
  **opt-in and off unless you enable it**, and it counts lists, projects, and
  tasks — never their contents.
- **No accounts-within-accounts, no social feed, no sharing by default.**
  People are added to your household deliberately.
- **No model inside CribList.** Agent access (MCP) lets an agent *you* run read
  and write through CribList; CribList itself runs no model and does nothing
  when no agent is attached.
- **No real-time multiplayer sync engine.** This is a household list app, not a
  shared-document editor; the offline outbox covers the common disconnected case
  without pretending to be more.
- **No hard delete as the default.** Containers archive rather than vanish, so
  history survives; a private row you do not own cannot be mutated at all.
