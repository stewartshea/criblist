import type { APIRoute } from 'astro';
import { SITE_BASE } from '../site.config';

// A curated, machine-readable index for LLMs and agents (the llms.txt
// convention). Generated rather than static so every URL follows the site's
// configured origin and base.
export const prerender = true;

const site = (import.meta.env.SITE ?? '').replace(/\/$/, '');
const base = SITE_BASE.replace(/\/$/, '');
const url = (route: string) => `${site}${base}/${route.replace(/^\//, '')}`;

const BODY = `# CribList

> CribList is a free, open source, self-hosted app for household lists and projects. It gives you Wunderlist-style speed for everyday lists and Trello-style Kanban boards for projects that grow up, on the same data, switched with one compact [ List | Board ] toggle. Every project, list, and task is private (only you) or family (everyone in the household), enforced in the API rather than merely hidden in the UI. It has no telemetry and runs no model; it can connect to an AI agent you run over MCP. It is the sibling app to CribTracker, the family and home care log, and is built to run beside it.

- License: Apache-2.0. Free forever; there is no paid tier, and no feature is withheld from either the self-hosted or the hosted build.
- Data: one SQLCipher-encrypted SQLite file per family; the file is the tenant boundary, and visibility (private/family) is a second boundary enforced on every query.
- Host: self-host it with Docker (binds 3010 API / 3011 web), or use My CribList, the hosted version at https://my.criblist.ca (hosted in Canada, free).
- Agent access: an embedded MCP server at POST /mcp (Streamable HTTP), authenticated with an opaque, per-family cl_ token, scoped to the token owner's visibility. CribList runs no model; the agent is a client you run.
- Sibling app: CribTracker (https://github.com/stewartshea/cribtracker) — the care log. CribList is the list and board app.
- Source: https://github.com/stewartshea/criblist

## Docs

- [Overview](${url('/')}): what CribList is and how to get it.
- [Features](${url('features/')}): lists, boards, smart views, spaces, themes, offline, MCP.
- [Self-hosting](${url('self-host/')}): run it with Docker.
- [My CribList (hosted)](${url('my-criblist/')}): the hosted version, run for you in Canada.
- [Installation](${url('getting-started/installation/')}): the two-container setup, and running beside CribTracker.
- [First run](${url('getting-started/first-run/')}): the first account, a first list, and inviting the household.
- [User guide](${url('guides/user-guide/')}): day-to-day use.
- [Agent access (MCP)](${url('reference/agent-access/')}): connect an AI agent, with the full tool list.
- [Security model](${url('reference/security/')}): what CribList encrypts and the threat model.
- [Architecture](${url('reference/architecture/')}): the file-per-family design and the CribTracker bridge.
- [Configuration](${url('reference/configuration/')}): environment variables.
- [Containers & volumes](${url('reference/containers/')}): what lives in each image.
- [Backup & restore](${url('guides/backup-and-restore/')}).
- [Reverse proxy & TLS](${url('guides/reverse-proxy-and-tls/')}).
- [Kubernetes](${url('guides/kubernetes/')}).
- [Roadmap](${url('project/roadmap/')}).
- [Contributing](${url('project/contributing/')}).

## Optional

- [Full documentation as one file](${url('llms-full.txt')}): every docs page concatenated.
- [Privacy policy](${url('privacy/')}).
`;

export const GET: APIRoute = () =>
	new Response(BODY, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
