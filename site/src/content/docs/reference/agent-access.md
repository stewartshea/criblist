---
title: Agent access (MCP)
description: Connect an AI agent to CribList over the Model Context Protocol — read your lists and add tasks, with every call scoped to your family and your visibility.
head:
  - tag: script
    attrs:
      type: application/ld+json
    content: |
      {"@context":"https://schema.org","@type":"FAQPage","mainEntity":[
        {"@type":"Question","name":"Does CribList include an AI model?","acceptedAnswer":{"@type":"Answer","text":"No. CribList exposes its own operations as MCP tools but runs no model, generates no summaries, and adds no AI. The agent is a client you run; CribList is the tool server."}},
        {"@type":"Question","name":"How do I connect an AI agent to CribList?","acceptedAnswer":{"@type":"Answer","text":"Generate a token under Settings, Agents, then point an MCP client at POST /mcp on your CribList host, using the token as a header credential. The page produces a ready-to-paste MCP config."}},
        {"@type":"Question","name":"Can an agent read my private lists?","acceptedAnswer":{"@type":"Answer","text":"Only if the token's owner can. Every tool runs with the account's user id and applies the same visibility predicate as the app, so a private list you do not own is invisible to the agent, and there is no delete tool."}}
      ]}
---

CribList exposes its own operations as **MCP (Model Context Protocol)** tools.
Point an agent at CribList's MCP endpoint and it can read a family's lists and
tasks, and add or update them, through the same validated routes the web app
uses.

CribList runs **no model**, generates **no summaries**, and adds **no "AI"**.
There is no background activity, and nothing changes when no agent is attached.
The agent is a client you run, wherever you already run it; CribList is the tool
server.

## Turning it on

1. Open **Settings → Agents**.
2. Press **Generate token**. The token is shown **once** — copy it then.
   CribList stores only its SHA-256 hash. A label is optional, for telling
   tokens apart.
3. Copy the MCP config the page generates, or use the template below.
4. **Revoke** a token at any time; access ends at the next request.

Tokens carry the `cl_` prefix and do not expire. Revoking is the control.

## Connect an agent

The server speaks **Streamable HTTP** at `/mcp` on your CribList host, and
authenticates with the token either as the `X-CribList-Token` header or as a
bearer credential.

### Claude Desktop / Claude Code

```json
{
  "mcpServers": {
    "criblist": {
      "type": "http",
      "url": "https://criblist.example.com/mcp",
      "headers": { "X-CribList-Token": "cl_…" }
    }
  }
}
```

Use the same shape for Cursor and any other client that supports a remote MCP
server with a custom header — an `Authorization: Bearer cl_…` header works just
as well.

### OpenCode

Add the server to your `opencode.json` (or the project's config):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "criblist": {
      "type": "remote",
      "url": "https://criblist.example.com/mcp",
      "enabled": true,
      "headers": { "X-CribList-Token": "cl_…" }
    }
  }
}
```

Both point at your own origin: self-hosted, that is your CribList web host, and
the `/mcp` endpoint is served by the same host as the app, so there is nothing
else to open.

## Privacy-scoped tool calls

This is the part that matters. Every tool runs with the **user id** of the
account that minted the token, and applies the same visibility predicate the app
uses on every read:

```sql
WHERE (visibility = 'family' OR owner_user_id = ?)
```

So an agent authenticated as you can see and touch exactly what you can in the
app — the family's shared lists **and** your own private ones — and **nothing
else**. It cannot read another member's private list through any tool, any
count, or any search, because there is no code path that would let it. There is
no "admin" tool that widens the scope.

## What an agent can do

Every tool is a thin shell over a route CribList already has, so an agent read is
the same read the app makes, and an agent write is a normal write.

### Read

| Tool | Answers |
| --- | --- |
| `whoami` | the signed-in account and its family |
| `list_spaces` | the private and family spaces, with their lists and projects |
| `list_lists` | every list the caller can see, with view mode and visibility |
| `list_projects` | the projects that group lists |
| `get_list` | one list's tasks, grouped by section or board column |
| `get_board` | one list's board: columns, cards, and WIP hints |
| `get_smart_view` | **My Day**, **Starred**, **Inbox**, **Assigned**, or **Upcoming** across every list |
| `get_task` | one task: notes, subtasks, labels, assignee, due date |
| `search_tasks` | a keyword search across the caller's visible tasks |

### Write

| Tool | Does |
| --- | --- |
| `create_list` / `create_project` | add a container (defaults to `private`) |
| `update_list` / `update_project` | rename, recolor, or re-file a container |
| `create_task` | add a task to a list (and optionally a column) |
| `update_task` | change title, notes, due date, labels, assignee, or column |
| `complete_task` / `uncomplete_task` | tick, or un-tick, a task |
| `star_task` / `unstar_task` | add or remove it from **Starred** |
| `add_to_my_day` / `remove_from_my_day` | place a task in **My Day** |
| `assign_task` | set the household member responsible |
| `add_subtask` / `update_subtask` / `complete_subtask` | manage a task's checklist |
| `add_label` / `assign_label` | create a label and attach it |
| `move_task` | file a task into another list or column |
| `share_task` / `unshare_task` | flip visibility between **family** and **private** |

There is deliberately **no delete tool**. A delete is destructive and
irreversible; it is out of scope for the agent surface, which is additive and
correctable. `move_task` and `update_task` cover the corrections an agent should
make.

### Resource

`criblist://family/export` — the whole family's visible data as JSON, the same
payload as **Settings → Data → Export**, filtered by the caller's visibility.
So an agent can pull everything it is allowed to see in one call.

## How it stays safe

- **The token resolves to exactly one family and one account.** Every call opens
  only that family's database and applies that account's visibility.
- **Only a hash is stored.** The token is a bearer credential: never logged,
  never shown again after creation. Unknown and revoked tokens get the same
  answer, so there is nothing to probe.
- **Writes are ordinary writes.** They carry the account that created the token
  as their author and pass the same validation as the app. A write to a `private`
  row the caller does not own is rejected.
- **Rate limited** per token (120 requests a minute), so a runaway agent cannot
  hammer the database.

See the [security model →](./security/) for the wider picture.

## What the agent does not get

- No model call, no summarising, no scheduled activity — nothing runs inside
  CribList.
- No new way into the data: every tool maps to an existing route.
- No delete, and no tool that can widen visibility it is not allowed to see.
- No change to what the app does when no agent is attached.
