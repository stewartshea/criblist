---
title: User guide
description: Day-to-day use of CribList — signing in, lists and boards, smart views, private and shared spaces, themes, and settings.
---

This is the app walkthrough. [Features →](../features/) is what exists; this is
what you do with it. If you have not run CribList yet, start with
[Installation →](../getting-started/installation/) and
[First run →](../getting-started/first-run/).

## Signing in

CribList serves the app on port **3011**. Open it and sign in with email and
password.

- **Create an account** is on the sign-in screen while registration is enabled.
- An invited household member goes to the join link instead of registering.

:::caution[Registration is open by default]
Anyone who can reach your instance can create an account until you turn
registration off. Set `SIGNUP_ENABLED=false` once your household is in.
:::

## The five pillars

On a phone, the bottom bar carries five destinations, each a full-size tap
target:

```
  My Day    Lists    Projects    Private    Shared
```

| Pillar | What it is |
| --- | --- |
| **My Day** | The handful of tasks you chose to focus on today, across every list. |
| **Lists** | A quick picker over every list you can see, then the lists themselves. |
| **Projects** | A quick picker over every project — the containers that group lists. |
| **Private** | Your **My Private Space**: everything `private` that you own. |
| **Shared** | The **Family Shared Space**: everything `family`. |

On a desktop the same destinations live in the left sidebar, alongside the
**Smart Views** below and the shared **Calendar** view.

## Smart Views

Smart Views cut across every list, so the thing you need surfaces without you
searching for it. They are the same rows with one more rule, not a separate
place to keep things.

- **My Day** — add a task to My Day from its row or its drawer (the sun icon),
  and it appears here regardless of which list it lives in.
- **Starred** — the `★` items. One tap on the star on any row, no confirm.
- **Inbox** — everything you quick-added that has not been filed into a list.
  Triage it into a list, or work straight out of the Inbox.
- **Assigned** — tasks assigned to you, pulled out of every shared list.
- **Upcoming** — every task with a due date, soonest first.

## Lists and projects

A **list** is the unit that carries the `[ List | Board ]` view. A **project**
is optional grouping (like a Trello board, or a folder) that a list can belong
to. A list may also float free of any project.

To create one, use the **+** next to **My Private Space** or **Family Shared
Space**, or the **New** action in the sidebar. Pick:

- a **name**
- an optional **icon** and **color** (a theme token, so it stays legible in
  every preset)
- **visibility** — **Private (only me)** or **Family shared**

Creating defaults to **private**. You can flip a list you own between private
and family at any time from its settings, and the badge always reflects what the
API actually enforces.

## Working in List view

List view is the fast path. A list opens with a **quick-add box at the top**:

1. Type a task title.
2. Press **Enter**.
3. Keep typing. The next task lands under it.

The row itself carries everything you need:

```
☐   Buy milk                                  ★   ⏰ Tomorrow   2/5
```

- **Tap the checkbox** to complete the task — the row's primary action, sized to
  hit without aiming.
- **Tap the star** to add or remove it from Starred. Immediate, no confirm.
- **Tap the due pill** to change the date.
- **Tap the `2/5` pill** to open the checklist.
- **Tap the row** to open the **task drawer** for notes, subtasks, labels,
  assignee, due date, the move menu, and visibility.

Completed items never clutter the open list. They collect in a **Completed
drawer** at the bottom, collapsed by default, with an inline **clear completed**.

## Working in Board view

Flip the `[ List | Board ]` toggle and the same tasks appear as cards across
columns. That is the whole trick — it is the same data, so a task you check off
in one view is checked off in the other.

- **Drag a card** to another column to change its status. The move is saved in a
  single transaction, and the board remembers that you were in Board view.
- **Rearrange the columns** themselves — drag a column by its handle on
  desktop, or open a column's menu (`⋮`) and **Move left** / **Move right**,
  which works the same on a phone.
- **Add a column** (for example **To do**, **Doing**, **Done**) and name it. The
  menu on any column also lets you add a new one **to its left or right**, so a
  stage that belongs earlier in the flow does not have to be dragged in from the
  end.
- **Label color bars** on a card come from theme tokens, so they read correctly
  in all 16 presets.
- A **checklist progress bar** and `2/5` count show subtask completion.
- **Assignee avatar pills** show who each card belongs to.
- The **column quick-add** at the foot of a column adds a card straight to that
  column.

On a phone the board never shrinks into an unusable mess — you get a
single-column switcher or a full-width, snap-scrolling track.

## The task drawer

Everything about a task lives in one bottom drawer, opened from a row or a card.
None of it is a separate page, and there is no second modal to learn.

- **Title and notes** — free text.
- **Subtasks** — the checklist that drives the `2/5` pill and the progress bar.
  Add items, tick them off. (A task under a task is not supported; use a
  subtask.)
- **Due date** — feeds **Upcoming** and the soonest-first ordering. The picker
  also shows a compact family availability hint for the day you choose — an
  at-a-glance "everyone is free", or who is busy — so you can schedule around the
  household.
- **Labels** — pick from the list's label set, or create one.
- **Assignee** — any member of the household.
- **My Day** — add or remove it from today's focus.
- **Move** — send the task to another list or project.
- **Visibility** — flip between **Private to me** and **Shared**.

## Private and shared, in practice

The space model is mirrored in the UI so you can reason about it at a glance:

- A **lock** icon means **only you**. A **people** icon means **the whole
  household**.
- New things are **private by default**. Sharing is a deliberate tap.
- A **private** item is invisible to other members **in the API**, not merely
  hidden on their screen. Even an owner cannot see it through the normal app.

:::tip[Who can do what]
**Any member** can create and manage their own lists and anything in the shared
space. **Owners and admins** can invite people and export or restore the
household's data. Admin roles govern the household; visibility governs content.
:::

## Working offline

A quick-add or a check-off made without a connection is held on the device and
sent when the app next talks to the server. The queue flushes when the app
mounts and every 60 seconds, and is capped to the most recent 200 entries. You
will see a toast when it syncs.

## Themes

The palette button in the header opens the **theme picker**. CribList ships
**8 palettes × light and dark = 16 presets**, plus a **custom theme editor** for
when none of them is quite right:

**Crib** (the default), **Forest**, **Sage**, **Slate**, **Espresso**,
**Terracotta**, **Ocean**, and **Blush**.

Your choice is applied before the page renders, so there is no flash of the
default palette on load.

## Calendars

CribList can pull the household's external calendars in and push due tasks back
out, using standard ICS links — no OAuth setup and nothing to register with
Google or Microsoft. Set a **household timezone**, connect an inbound `.ics` /
`webcal://` feed (Google, Hotmail / Outlook.com, Apple iCloud, Nextcloud, school
or sports schedules), and optionally generate a revocable link so CribList's due
tasks appear in your own calendar.

Each feed has a **share mode** — **Private**, **Busy only**, or **Family** — so a
work calendar can contribute free/busy times without exposing its event titles.
Your secret feed URL is encrypted at rest and never shown to other household
members. The shared **Calendar** view (Month, Week, or Agenda) and the due-date
picker's availability hints both read from these feeds, so you can find a free
day and schedule a task on it in one place.

See [Calendars →](./calendars/) for the step-by-step setup.

## Settings

**Settings** is grouped a few ways:

- **Profile** — your name and account.
- **Family sharing** — invite people, see members and roles, and copy the family
  code.
- **Agents** — mint and revoke the MCP tokens an AI agent uses.
- **Data** — export a backup, restore from one.

## Agent access (MCP)

**Settings → Agents** mints an opaque token an AI agent uses to read your lists
and add tasks over the **Model Context Protocol**. A token is shown **once** —
CribList stores only its hash — can be labelled, and is **revoked** at any time,
with access ending at the next request. The panel also produces a ready-to-paste
MCP config. Only an owner or admin can create or revoke a token, and CribList
runs no model of its own.

See [Agent access (MCP) →](../reference/agent-access/) for the endpoint and the
full tool list.

## Getting help

Something wrong, or a question the docs do not answer?
[Open an issue](https://github.com/stewartshea/criblist/issues) or ask in the
[Discord](https://discord.gg/3jHqNgrxWF) — an issue on the tracker is the fastest
route to a fix.
