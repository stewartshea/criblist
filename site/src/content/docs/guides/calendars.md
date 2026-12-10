---
title: Calendars
description: Pull the family's calendars into CribList and push due tasks back out — standard ICS in and out, no OAuth app setup, and secret URLs encrypted at rest.
head:
  - tag: script
    attrs:
      type: application/ld+json
    content: |
      {"@context":"https://schema.org","@type":"FAQPage","mainEntity":[
        {"@type":"Question","name":"How does CribList sync calendars without OAuth?","acceptedAnswer":{"@type":"Answer","text":"With standard ICS feeds, in and out. You paste a secret .ics or webcal:// URL to pull events into CribList, and CribList hands you a revocable .ics link you subscribe to for due tasks. There is no Google or Microsoft app to register and no cloud console setup."}},
        {"@type":"Question","name":"Can other family members see my calendar's details?","acceptedAnswer":{"@type":"Answer","text":"Only if you choose to share them. Private is invisible to everyone else, Busy only shows other members the free or busy times with titles, locations, and descriptions stripped, and Family shows full details. Your secret ICS URL is encrypted at rest and is never shown to other household members."}},
        {"@type":"Question","name":"How current is the calendar?","acceptedAnswer":{"@type":"Answer","text":"CribList refreshes inbound feeds every 15 minutes and on demand with the Sync button. Your external calendar app polls CribList's outbound feed on its own schedule, often every 12 to 24 hours, so a new task can take that long to appear in Google Calendar or Outlook.com."}}
      ]}
---

Households rarely share one calendar app. One person lives in Google Calendar,
another in Hotmail / Outlook.com, the kids' school and sports schedules arrive as
iCloud or webcal feeds, and work calendars are best kept out of the family
altogether. CribList meets all of that with plain **iCalendar (`.ics`)**
subscriptions — the same standard every calendar app already speaks.

Calendar sync in CribList runs in **two directions**, and both use standard ICS
feeds:

- **Inbound** — paste a calendar's secret `.ics` / `webcal://` URL and its events
  appear on CribList's shared **Calendar** view, next to everyone's due tasks.
- **Outbound** — generate a secret, revocable `.ics` link for the tasks due in
  your lists, and subscribe to it from Google Calendar, Outlook.com, or Apple
  Calendar so due dates show up where you already look.

There is **no OAuth app to register, no cloud console setup, and no external
service in the middle**. Everything you connect is stored inside your family's
own encrypted (SQLCipher) database, and the secret URLs you paste are encrypted
at rest and only ever shown back to you.

:::note[Events are read-only]
Pulling a calendar in only reads it. CribList never creates, edits, or deletes
events in your external calendars, and you cannot edit an inbound event from
CribList. Outbound subscriptions are one-way too: CribList publishes due tasks,
your calendar app polls them.
:::

Everything below lives under **Settings → Calendars**.

## Step 1: Set your household timezone

Set the household timezone first — it decides which calendar day a timed event
lands on for the whole family.

1. Open **Settings → Calendars**.
2. Under **Household Timezone**, pick your IANA timezone (for example
   `America/Toronto`), or press **Use browser timezone** to fill it in.
3. Save.

All-day events keep their own date with no timezone shift. Timed events are
converted into this timezone when CribList decides which days they fall on, so
the calendar view matches the wall clock the household actually lives on.

## Step 2: Pull family calendars into CribList (inbound ICS)

Add each external calendar as its own feed so you can name it, color it, and
choose who sees what. You need that calendar's **secret ICS URL**, which is a
one-line link the provider generates. It is private to you — anyone with the link
can read that calendar — so treat it like a password.

### Google Calendar

1. Open Google Calendar on the web and find the calendar under **My calendars**.
2. Hover it, click the **⋮** menu, and choose **Settings and sharing**.
3. Scroll to **Integrate calendar**.
4. Copy the **Secret address in iCal format** — a URL ending in `.ics`.
5. In CribList, under **Connected Calendars**, paste it into **ICS / webcal URL**,
   give the calendar a name and a color, pick a **Share mode**, and press
   **Add calendar**.

### Hotmail / Outlook.com

1. Open Outlook.com and go to **Settings → Calendar → Shared calendars**.
2. Under **Publish a calendar**, choose the calendar and a permission level
   (free/busy or full details), then press **Publish**.
3. Copy the **ICS** link it produces.
4. Paste it into **ICS / webcal URL** in CribList and add the calendar.

:::caution[Some employer-managed Microsoft 365 accounts block publishing]
ICS publishing must be enabled by your organisation's admin. On a managed work
or school Microsoft 365 account, the **Publish** controls may be missing or the
link may not work. If so, use a personal account or ask your admin — CribList
cannot publish on the provider's behalf, and this is the one case where a work
calendar genuinely may not be shippable.
:::

### Apple iCloud / Calendar

1. On a Mac, open **Calendar**, select the calendar, and choose
   **Share Calendar**. On iCloud.com, use the share control next to the calendar.
2. Turn on **Public Calendar** and copy the link it shows (a `webcal://` URL).
3. Paste that link into **ICS / webcal URL** in CribList and add the calendar.

CribList accepts `webcal://` links directly and rewrites them to `https://`
behind the scenes, so you can paste exactly what iCloud gives you.

### Nextcloud, Fastmail, school & sports feeds

Anything that publishes a standard `.ics` or `webcal://` subscription URL works
the same way: paste it into **ICS / webcal URL**. That covers Nextcloud and
Radicale, Fastmail, and the public schedule feeds schools and sports clubs hand
out. Self-hosters serving a calendar on a LAN should see
[Self-hosting options](#self-hosting-options) below.

## Privacy & share modes

When you add a feed, its **Share mode** decides what other household members can
see. You always see your own feeds in full, including the secret URL.

| Share mode | Who sees what |
| --- | --- |
| **Private** | Only you. The feed, its events, and its availability counts are completely invisible to everyone else. |
| **Busy only** (recommended for work calendars) | Other members see the times, the owner, and a color, but every title reads **Busy** and locations and descriptions are stripped. The original text never leaves the API. |
| **Family** | The whole household sees full event details — title, time, location, and description. |

**Busy only** is the right default for a work calendar: your family sees when you
are tied up and can pick a free evening, without your meeting titles being
shared. The redaction happens in the API, so the details are never sent to a
member's device in the first place.

Two guarantees hold for every mode:

- **Your secret ICS URL is encrypted at rest** inside the family's SQLCipher
  database, and it is **only ever returned to you** — other household members
  always receive a feed they can see with no URL attached. It is never written to
  logs, even when a sync fails.
- **Only you can change or remove your feed.** Other members can trigger a
  refresh, but nothing else.

## Step 3: Sync CribList due tasks into your calendar app (outbound ICS)

This is the other direction: CribList publishes the tasks that have a due date,
and your calendar app subscribes to them.

1. Open **Settings → Calendars** and find
   **Sync CribList tasks to external calendars**.
2. Give the link an optional **label**.
3. Choose a **scope**:
   - **All my visible tasks** — every task you can see with a due date, private
     and family alike.
   - **Family shared tasks only** — just the household's shared tasks.
   - **Assigned to me** — only tasks assigned to you.
4. Optionally tick **Include completed tasks**.
5. Press **Create subscription link**.

CribList shows the full URL **once** — it looks like this:

```
https://<your-host>/api/cal/cl_cal_….ics
```

Copy it and subscribe from your calendar app. CribList stores only a hash of the
token, so this is the only time the link is shown; **Revoke** it at any time and
that subscription stops working at the next request.

### Google Calendar

**Other calendars → + → From URL**, paste the link, and add the calendar.

### Hotmail / Outlook.com

**Add calendar → Subscribe from web**, paste the link, name it, and save.

### Apple Calendar

On macOS, **File → New Calendar Subscription…** and paste the link. On iOS,
**Settings → Calendar → Accounts → Add Subscribed Calendar** and paste it.

Each due task appears as an all-day item. They are published as **transparent**,
so a task due date does not make you look busy in a work calendar's free/busy
view.

## Using the shared Calendar & availability picker

The **Calendar** view gathers every visible family feed and every due task onto
one surface, so you can see the week at a glance without cross-sharing anything.

- **Month / Week / Agenda** — switch with the segmented control in the toolbar.
  Month shows a grid with a few items per day; Week and Agenda list each day's
  events and tasks in order.
- **Open days** — toggle this to highlight the days in view where nobody has
  anything scheduled. It is the fastest way to find a free date for a get-together
  or a chore.
- **Quick-add a task on a free date** — select a day in the calendar and use the
  inline **Add task due…** box to drop a task straight onto it.
- **Availability in the task drawer** — open any task's drawer, and under
  **Due date** CribList shows a compact availability line for the selected day
  ("Everyone is free" or "2 family events · Busy: Shea, Sarah") plus an expandable
  **Check family availability** mini-month. Tap a day in it to set the due date
  immediately, without leaving the drawer.

Availability respects share modes: a **Private** calendar never contributes to
another member's counts, and a **Busy only** calendar contributes a busy mark
without its title.

## Refresh timing & what to expect

Calendar sync is not instant, in either direction, and that is normal for ICS:

- **Inbound** — CribList refreshes every connected feed **every 15 minutes** by
  default (configurable when self-hosting). You can also press **Sync** in the
  Calendar toolbar, or **Sync now** on a feed in Settings, to pull a fresh copy
  on demand. Feeds that keep failing back off and show a visible error in
  Settings rather than retrying noisily.
- **Outbound** — your external calendar app controls how often it re-reads
  CribList's `.ics` link. **Google Calendar and Outlook.com typically poll every
  12 to 24 hours**, so a task added now may not appear there until later.
- **Read-only** — calendar events pulled into CribList are read-only: you can see
  them, plan around them, and check availability from them, but you edit them in
  the app they came from.

## Self-hosting options

Two environment variables tune calendar sync on your own instance. Both are
optional and documented in full under
[Configuration →](../reference/configuration/#calendars).

- **`CALENDAR_SYNC_INTERVAL_MINUTES`** (default `15`) — how often CribList polls
  connected inbound feeds. Lower it for near-real-time, or set it to `0` to
  disable background polling and sync only on demand.
- **`CALENDAR_ALLOW_PRIVATE_URLS`** (default `false`) — allow feeds that resolve
  to private or loopback addresses, for a Nextcloud, Radicale, or other calendar
  server on your LAN. It is off by default because CribList fetches
  user-supplied URLs and otherwise blocks internal addresses to prevent
  server-side request forgery.

See the rest of [Configuration →](../reference/configuration/) for the syntax and
defaults, and [Security model →](../reference/security/) for how the encrypted
per-family database fits together.
