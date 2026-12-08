---
title: First run
description: Register the first account, create a list, and invite the rest of the household.
---

## Back up the master key before you log in

The very first thing worth doing is getting `CRIBLIST_MASTER_KEY` out of the
server and into your password manager. Every family's database is encrypted with
a key derived from it, and there is no recovery path.

```bash
# read it out of the .env you already have
grep CRIBLIST_MASTER_KEY /path/to/criblist/.env
```

Store it **somewhere other than the data volume** — a synced password manager is
ideal. A backup of the volume sitting next to the same key on the same disk
protects you from nothing.

Full procedure: [Backup & restore → back up the key](../guides/backup-and-restore/#1-back-up-the-master-key).

## Create the first account

Open <http://localhost:3011> and register.

- If `ADMIN_EMAIL` is set, that address gets platform admin on first boot.
- If it is left empty, **the first account to register becomes the platform
  admin**. Register yourself first on a fresh instance.

:::caution[Close registration once the household is set up]
Leaving `SIGNUP_ENABLED` at its default means anyone who can reach your instance
can create an account. Set `SIGNUP_ENABLED=false` once you have invited
everyone, or set it explicitly to keep it open. When set, the env var is
authoritative.
:::

## Create your first list

From the sidebar, add a **list** under either **My Private Space** (only you) or
**Family Shared Space** (everyone). It is the same form either way — you are
choosing who can see it, not what kind of thing it is.

Give it a name and, if you like, an icon and a color. A new list opens in
**List view** with a quick-add box at the top: type `milk`, press Enter, type
`eggs`, press Enter. That is the whole interaction model for the common case.

Flip the `[ List | Board ]` toggle at the top-right and the same list renders as
a board. A list with no columns yet shows a single "Tasks" column; add columns
(**To do**, **Doing**, **Done**) and drag cards across.

:::tip[Your first project]
A **project** is just a list that groups other lists — like a Trello board, or a
folder. The move, the renovation, and the trip are projects; the grocery run is
a list. Both can be private or family-shared, and both have the `[ List | Board ]`
toggle.
:::

## Invite the household

Open **Settings → Family sharing** and generate an invite, or add a member
directly. Accepting it adds a user to the same household with a role:

| Role | Can do |
| --- | --- |
| **Owner** | Everything, including export, restore, and member removal |
| **Admin** | Manage lists and members; cannot remove the owner |
| **Member** | Create, edit, and complete their own and the household's shared lists |

Everyone in the household sees every **family** list. Nobody else sees a
**private** list — not even the owner. That is the point of the space model.

## Try the offline outbox

Turn off your laptop's or phone's connection and quick-add a task. The form
holds the task under the `criblist.outbox` localStorage key (capped to the most
recent 200 entries) and replays it when connectivity returns. This is what makes
a quick-add work in a basement or a parking garage.

## Pick a theme

The palette button in the header opens the theme picker: **8 palettes × light
and dark = 16 presets**, plus a custom theme editor. The default is **crib**,
derived from the CribList mark. Your choice is applied before the page renders,
so there is no flash of the default palette on load.

## Connect an agent (optional)

Open **Settings → Agents** and press **Generate token**. Copy the token — it is
shown exactly once — and paste the generated MCP config into your AI client. See
[Agent access (MCP) →](../reference/agent-access/).

## What to do next

- [User guide](../guides/user-guide/) — day-to-day use, in detail
- [Backup & restore](../guides/backup-and-restore/) — set up a real backup now, not later
- [Security model](../reference/security/) — what is and isn't encrypted
- [Configuration](../reference/configuration/) — every environment variable
