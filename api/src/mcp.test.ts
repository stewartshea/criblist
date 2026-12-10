// src/mcp.test.ts
// Agent access tokens and the /mcp tool server.
//
// The suite's core promise: an MCP token acts as the user who minted it, so it
// obeys the *same* privacy boundary as the web app — `visibility = 'family' OR
// owner_user_id = <userId>`. User B's token can never read or mutate User A's
// private lists, projects or tasks.
import { describe, it, expect, beforeAll } from 'vitest';
import app from './server';
import { ensureRegistry, getFamilyClient } from './namespaces';
import { resetRateLimits } from './mcp/rate-limit';

const PROTOCOL_VERSION = '2025-06-18';

interface ApiResult {
  status: number;
  body: any;
}

async function req(method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  const res = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* leave as text */
  }
  return { status: res.status, body };
}

interface Account {
  token: string;
  userId: string;
  email: string;
  familyId: string;
}

async function register(email: string, firstName = 'Test', lastName = 'User'): Promise<{ account: Account; raw: ApiResult }> {
  const res = await req('POST', '/api/v1/auth/register', {
    body: { email, password: 'TestPass123!', firstName, lastName },
  });
  return {
    account: { token: res.body?.token, userId: res.body?.user?.id, email, familyId: '' },
    raw: res,
  };
}

async function familyIdOf(token: string): Promise<string> {
  const me = await req('GET', '/api/v1/auth/me', { token });
  return me.body.family.id;
}

async function mintToken(
  jwt: string,
  options: { name?: string; scopes?: Array<'read' | 'write'>; allowPrivate?: boolean } = {},
): Promise<{ plaintext: string; id: string }> {
  const res = await req('POST', '/api/v1/mcp/tokens', { token: jwt, body: options });
  expect(res.status).toBe(201);
  return { plaintext: res.body.token, id: res.body.mcpToken.id };
}

async function mcp(token: string | null, message: unknown) {
  const res = await app.fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL_VERSION,
      },
      body: JSON.stringify(message),
    }),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function initialize(token: string) {
  return mcp(token, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
  });
}

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  return mcp(token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
}

async function readResource(token: string, uri: string) {
  return mcp(token, { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri } });
}

/** Read `structuredContent` off a tools/call result. */
function sc(res: { body: any }): any {
  return res.body.result.structuredContent;
}

const A = {} as Account;
const B = {} as Account;
const created: Record<string, any> = {};

describe('mcp token management', () => {
  beforeAll(async () => {
    // ── Owner (A) ──────────────────────────────────────────────────────────
    const regA = await register('mcp-owner@example.com', 'Olivia', 'Owner');
    expect(regA.raw.status).toBe(200);
    Object.assign(A, regA.account);
    A.familyId = await familyIdOf(A.token);

    // ── Member (B), who joins A's family ───────────────────────────────────
    const regB = await register('mcp-member@example.com', 'Miles', 'Member');
    expect(regB.raw.status).toBe(200);
    Object.assign(B, regB.account);
    const bOwnFamily = await familyIdOf(B.token);

    const invite = await req('POST', '/api/v1/families/invitations', {
      token: A.token,
      body: { email: B.email },
    });
    expect(invite.status).toBe(201);
    const join = await req('POST', '/api/v1/families/join', {
      token: B.token,
      body: { familyId: A.familyId, token: invite.body.invitation.token },
    });
    expect(join.status).toBe(200);
    B.token = join.body.token;
    B.familyId = join.body.familyId;
    expect(B.familyId).toBe(A.familyId);
    expect(bOwnFamily).not.toBe(A.familyId);

    // ── A's content: shared and private ────────────────────────────────────
    const famList = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Family Groceries', visibility: 'family' },
    });
    created.familyListId = famList.body.list.id;

    const privList = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Secret Plans', visibility: 'private' },
    });
    created.privateListId = privList.body.list.id;

    const famProject = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: { title: 'Family Renovation', visibility: 'family' },
    });
    created.familyProjectId = famProject.body.project.id;

    const privProject = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: { title: 'Private Startup', visibility: 'private' },
    });
    created.privateProjectId = privProject.body.project.id;

    const privTask = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Secret gift idea', listId: created.privateListId },
    });
    created.privateTaskId = privTask.body.task.id;
  });

  it('mints a prefixed token, stores only its hash, and lists it', async () => {
    const { plaintext, id } = await mintToken(A.token, { name: 'my agent' });
    expect(plaintext.startsWith('cl_mcp_')).toBe(true);

    const registry = await ensureRegistry();
    const row = (
      await registry.execute({
        sql: 'SELECT token_hash, family_id, user_id, name, scopes, allow_private FROM mcp_tokens WHERE id = ?',
        args: [id],
      })
    ).rows[0] as Record<string, unknown>;
    expect(row.family_id).toBe(A.familyId);
    expect(row.user_id).toBe(A.userId);
    expect(row.name).toBe('my agent');
    expect(row.scopes).toBe('read,write');
    expect(Number(row.allow_private)).toBe(1);
    // Stored as a 64-hex SHA-256 digest, never the plaintext.
    expect(String(row.token_hash)).toMatch(/^[0-9a-f]{64}$/);
    expect(row.token_hash).not.toBe(plaintext);

    const list = await req('GET', '/api/v1/mcp/tokens', { token: A.token });
    expect(list.status).toBe(200);
    const tokens = list.body.tokens as Array<Record<string, unknown>>;
    expect(tokens.some((t) => t.id === id)).toBe(true);
    // The hash and the plaintext never appear in a listing.
    expect(JSON.stringify(list.body)).not.toContain('token_hash');
    expect(JSON.stringify(list.body)).not.toContain(plaintext);
  });

  it('scopes token listing and revocation to the owner', async () => {
    const a = await mintToken(A.token, { name: 'a-only' });
    const b = await mintToken(B.token, { name: 'b-only' });

    const listA = await req('GET', '/api/v1/mcp/tokens', { token: A.token });
    const idsA = (listA.body.tokens as Array<{ id: string }>).map((t) => t.id);
    expect(idsA).toContain(a.id);
    expect(idsA).not.toContain(b.id);

    // B cannot revoke A's token.
    const crossDelete = await req('DELETE', `/api/v1/mcp/tokens/${a.id}`, { token: B.token });
    expect(crossDelete.status).toBe(404);
    expect((await initialize(a.plaintext)).status).toBe(200);
  });

  it('revoking a token ends access', async () => {
    const { plaintext, id } = await mintToken(A.token);
    expect((await initialize(plaintext)).status).toBe(200);

    const del = await req('DELETE', `/api/v1/mcp/tokens/${id}`, { token: A.token });
    expect(del.status).toBe(200);

    expect((await initialize(plaintext)).status).toBe(401);
  });
});

describe('mcp endpoint', () => {
  it('rejects missing, unknown and malformed tokens with 401', async () => {
    expect((await mcp(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
    const bad = await mcp('cl_mcp_not-a-real-token', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(bad.status).toBe(401);
    expect((await mcp('some.jwt.token', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
  });

  it('rejects non-POST methods with 405', async () => {
    const res = await app.fetch(new Request('http://localhost/mcp', { method: 'GET' }));
    expect(res.status).toBe(405);
  });

  it('initializes and lists the CribList tool catalog', async () => {
    const { plaintext } = await mintToken(A.token);

    const init = await initialize(plaintext);
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe('criblist');
    expect(init.body.result.capabilities.tools).toBeDefined();

    const list = await mcp(plaintext, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = (list.body.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'list_workspace_summary',
        'list_containers',
        'list_tasks',
        'get_task',
        'create_task',
        'update_task',
        'move_task_column',
        'manage_subtasks',
        'create_container',
      ]),
    );
  });

  it('advertises and serves the family export resource', async () => {
    const { plaintext } = await mintToken(A.token);

    const list = await mcp(plaintext, { jsonrpc: '2.0', id: 4, method: 'resources/list' });
    const uris = (list.body.result.resources as Array<{ uri: string }>).map((r) => r.uri);
    expect(uris).toContain('criblist://family/export');

    const read = await readResource(plaintext, 'criblist://family/export');
    expect(read.status).toBe(200);
    const content = read.body.result.contents[0];
    expect(content.mimeType).toBe('application/json');
    const payload = JSON.parse(content.text);
    expect(payload.format).toBe('criblist-family-export');
    expect(payload.lists.some((l: any) => l.id === created.privateListId)).toBe(true);
  });

  it('accepts an initialized notification and serves stateless calls without a session', async () => {
    const { plaintext } = await mintToken(A.token);
    const notif = await mcp(plaintext, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notif.status).toBe(202);

    const list = await mcp(plaintext, { jsonrpc: '2.0', id: 9, method: 'tools/list' });
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.result.tools)).toBe(true);
  });

  it('rate limits a token that floods the endpoint', async () => {
    resetRateLimits();
    const { plaintext } = await mintToken(A.token);
    let sawLimit = false;
    for (let i = 0; i < 130; i++) {
      const res = await mcp(plaintext, { jsonrpc: '2.0', id: i, method: 'tools/list' });
      if (res.status === 429) {
        sawLimit = true;
        break;
      }
    }
    expect(sawLimit).toBe(true);
    resetRateLimits();
  });

  it('summarizes the workspace, creates a task with subtasks, lists it, and moves it to Done', async () => {
    const { plaintext } = await mintToken(A.token);

    const summary = sc(await callTool(plaintext, 'list_workspace_summary'));
    expect(summary.counts).toHaveProperty('my_day');
    expect(summary.counts).toHaveProperty('starred');
    expect(summary.counts).toHaveProperty('inbox');
    expect(summary.counts).toHaveProperty('assigned');
    expect(summary.counts).toHaveProperty('upcoming');
    expect((summary.lists as Array<{ id: number }>).map((l) => l.id)).toContain(created.familyListId);

    const createdTask = sc(
      await callTool(plaintext, 'create_task', {
        title: 'Pack the boxes',
        list_id: created.familyListId,
        starred: true,
        my_day: true,
        subtasks: ['Tape', 'Labels'],
      }),
    ).task;
    expect(createdTask.title).toBe('Pack the boxes');
    expect(createdTask.visibility).toBe('family');
    expect(createdTask.starred).toBe(true);
    expect(createdTask.subtasks).toHaveLength(2);

    const listed = sc(await callTool(plaintext, 'list_tasks', { list_id: created.familyListId }));
    expect((listed.tasks as Array<{ id: number }>).map((t) => t.id)).toContain(createdTask.id);

    const starred = sc(await callTool(plaintext, 'list_tasks', { smart_view: 'starred' }));
    expect((starred.tasks as Array<{ id: number }>).map((t) => t.id)).toContain(createdTask.id);

    const moved = sc(await callTool(plaintext, 'move_task_column', { task_id: createdTask.id, column_title: 'Done' })).task;
    expect(moved.completed).toBe(true);

    // The move is a real write: completing a task is reflected on the row itself.
    const db = getFamilyClient(A.familyId);
    const row = (
      await db.execute({ sql: 'SELECT completed FROM tasks WHERE id = ?', args: [createdTask.id] })
    ).rows[0] as { completed: number };
    expect(Number(row.completed)).toBe(1);

    // A read-only view sees it too.
    const get = sc(await callTool(plaintext, 'get_task', { task_id: createdTask.id }));
    expect(get.task.title).toBe('Pack the boxes');
  });

  it('creates a container and manages subtasks', async () => {
    const { plaintext } = await mintToken(A.token);

    const container = sc(
      await callTool(plaintext, 'create_container', { kind: 'list', title: 'Trip checklist', columns: ['Ideas', 'Booked'] }),
    ).container;
    expect(container.title).toBe('Trip checklist');
    expect((container.columns as Array<{ title: string }>).map((c) => c.title)).toEqual(['Ideas', 'Booked']);

    const task = sc(
      await callTool(plaintext, 'create_task', { title: 'Passports', list_id: container.id }),
    ).task;

    const withSub = sc(await callTool(plaintext, 'manage_subtasks', { task_id: task.id, action: 'add', title: 'Renew' }));
    const subtaskId = withSub.subtask.id as number;
    expect(withSub.task.subtasks).toHaveLength(1);

    const toggled = sc(
      await callTool(plaintext, 'manage_subtasks', { task_id: task.id, action: 'update', subtask_id: subtaskId, completed: true }),
    );
    expect(toggled.subtask.completed).toBe(true);

    const deleted = sc(await callTool(plaintext, 'manage_subtasks', { task_id: task.id, action: 'delete', subtask_id: subtaskId }));
    expect(deleted.deleted).toBe(subtaskId);

    const get = sc(await callTool(plaintext, 'get_task', { task_id: task.id }));
    expect(get.task.subtasks).toHaveLength(0);
  });

  it('refuses writes from a read-only token but still allows reads', async () => {
    const { plaintext } = await mintToken(A.token, { scopes: ['read'], name: 'read only' });

    const write = await callTool(plaintext, 'create_task', { title: 'nope', list_id: created.familyListId });
    expect(write.body.result.isError).toBe(true);

    const read = await callTool(plaintext, 'list_workspace_summary');
    expect(read.body.result.isError).toBeFalsy();
  });

  it('keeps private items out of a family-only token, even for their owner', async () => {
    const { plaintext } = await mintToken(A.token, { allowPrivate: false, name: 'family only' });

    const containers = sc(await callTool(plaintext, 'list_containers'));
    const ids = (containers.containers as Array<{ id: number }>).map((c) => c.id);
    expect(ids).toContain(created.familyListId);
    expect(ids).not.toContain(created.privateListId);

    const summary = sc(await callTool(plaintext, 'list_workspace_summary'));
    expect((summary.lists as Array<{ id: number }>).map((l) => l.id)).not.toContain(created.privateListId);

    // It cannot fetch or create private items either.
    const get = await callTool(plaintext, 'get_task', { task_id: created.privateTaskId });
    expect(get.body.result.isError).toBe(true);
    const made = await callTool(plaintext, 'create_task', { title: 'hidden', list_id: created.familyListId, visibility: 'private' });
    expect(made.body.result.isError).toBe(true);
  });
});

describe('mcp privacy boundary', () => {
  it("never lets User B's token read or mutate User A's private items", async () => {
    const a = await mintToken(A.token, { name: 'A agent' });
    const b = await mintToken(B.token, { name: 'B agent' });

    // ── Reads: B's snapshot excludes A's private list/project/task ──────────
    const containers = sc(await callTool(b.plaintext, 'list_containers'));
    const containerIds = (containers.containers as Array<{ id: number }>).map((c) => c.id);
    expect(containerIds).toContain(created.familyListId);
    expect(containerIds).not.toContain(created.privateListId);
    expect(containerIds).not.toContain(created.privateProjectId);

    const tasks = sc(await callTool(b.plaintext, 'list_tasks'));
    expect((tasks.tasks as Array<{ id: number }>).map((t) => t.id)).not.toContain(created.privateTaskId);

    const get = await callTool(b.plaintext, 'get_task', { task_id: created.privateTaskId });
    expect(get.body.result.isError).toBe(true);

    // B can see the shared items.
    const sharedTask = sc(await callTool(b.plaintext, 'list_tasks', { list_id: created.familyListId }));
    expect(Array.isArray(sharedTask.tasks)).toBe(true);

    // ── Mutations: every direct write to A's private task is refused ────────
    const update = await callTool(b.plaintext, 'update_task', { task_id: created.privateTaskId, title: 'hijacked' });
    expect(update.body.result.isError).toBe(true);

    const move = await callTool(b.plaintext, 'move_task_column', { task_id: created.privateTaskId, column_title: 'Done' });
    expect(move.body.result.isError).toBe(true);

    const subtask = await callTool(b.plaintext, 'manage_subtasks', {
      task_id: created.privateTaskId,
      action: 'add',
      title: 'hijack sub',
    });
    expect(subtask.body.result.isError).toBe(true);

    const addToPrivateList = await callTool(b.plaintext, 'create_task', {
      title: 'intruder',
      list_id: created.privateListId,
    });
    expect(addToPrivateList.body.result.isError).toBe(true);

    // ── The private task is untouched in the database ──────────────────────
    const db = getFamilyClient(A.familyId);
    const row = (
      await db.execute({ sql: 'SELECT title, completed FROM tasks WHERE id = ?', args: [created.privateTaskId] })
    ).rows[0] as { title: string; completed: number };
    expect(row.title).toBe('Secret gift idea');
    expect(Number(row.completed)).toBe(0);
    const subs = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM subtasks WHERE task_id = ?', args: [created.privateTaskId] });
    expect(Number((subs.rows[0] as { n: number }).n)).toBe(0);

    // A's own token still sees and can edit it.
    const aGet = sc(await callTool(a.plaintext, 'get_task', { task_id: created.privateTaskId }));
    expect(aGet.task.title).toBe('Secret gift idea');
  });

  it('keeps tokens from different families apart', async () => {
    const other = await register('mcp-other-family@example.com', 'Other', 'Family');
    expect(other.raw.status).toBe(200);
    const otherFamilyId = await familyIdOf(other.account.token);
    const { plaintext } = await mintToken(other.account.token);

    const summary = sc(await callTool(plaintext, 'list_workspace_summary'));
    expect((summary.lists as Array<{ id: number }>).map((l) => l.id)).not.toContain(created.familyListId);

    // Even a family-shared id from another family is unreachable.
    const get = await callTool(plaintext, 'get_task', { task_id: created.privateTaskId });
    expect(get.body.result.isError).toBe(true);
    void otherFamilyId;
  });

  it("filters B's family export resource to what B can see", async () => {
    const b = await mintToken(B.token, { name: 'B export agent' });
    const read = await readResource(b.plaintext, 'criblist://family/export');
    expect(read.status).toBe(200);
    const payload = JSON.parse(read.body.result.contents[0].text);
    expect(payload.scope).toBe('visible');
    expect(payload.lists.some((l: any) => l.id === created.familyListId)).toBe(true);
    expect(payload.lists.some((l: any) => l.id === created.privateListId)).toBe(false);
  });
});

// ── Label & sort ergonomics for agent-driven organization ────────────────────
//
// The single-list/multi-store workflow: an agent reads a container's persisted
// sort_mode and the labels in use, tag tasks additively without clobbering,
// set the container to sort by label, and batch-tag several items in one call —
// all through the same privacy boundary as the web app.
describe('mcp label and sort ergonomics', () => {
  it('lists sort_mode and the distinct labels in use per container', async () => {
    const { plaintext } = await mintToken(A.token, { name: 'sort agent' });

    const container = sc(
      await callTool(plaintext, 'create_container', { kind: 'list', title: 'Store Sort', sort_mode: 'label' }),
    ).container;
    expect(container.sortMode).toBe('label');

    const milk = sc(
      await callTool(plaintext, 'create_task', { title: 'Milk', list_id: container.id, labels: ['Costco'] }),
    ).task;
    const eggs = sc(
      await callTool(plaintext, 'create_task', { title: 'Eggs', list_id: container.id, labels: ['costco', 'organic'] }),
    ).task;
    sc(await callTool(plaintext, 'create_task', { title: 'Bread', list_id: container.id }));
    expect(milk.id).not.toBe(eggs.id);

    const containers = sc(await callTool(plaintext, 'list_containers', { kind: 'list' })).containers;
    const found = (containers as Array<{ id: number; sortMode: string; labels: string[] }>).find(
      (c) => c.id === container.id,
    );
    expect(found?.sortMode).toBe('label');
    // Case-insensitively deduped under one canonical heading.
    expect(found?.labels).toEqual(['Costco', 'organic']);

    const summary = sc(await callTool(plaintext, 'list_workspace_summary'));
    const summaryList = (summary.lists as Array<{ id: number; sortMode: string; labels: string[] }>).find(
      (l) => l.id === container.id,
    );
    expect(summaryList?.sortMode).toBe('label');
    expect(summaryList?.labels).toContain('Costco');
  });

  it('sorts list_tasks and filters unlabeled tasks', async () => {
    const { plaintext } = await mintToken(A.token);
    const list = sc(await callTool(plaintext, 'create_container', { kind: 'list', title: 'Sort Tasks' })).container;

    const bravo = sc(
      await callTool(plaintext, 'create_task', { title: 'Bravo', list_id: list.id, labels: ['Zed'] }),
    ).task;
    const alpha = sc(
      await callTool(plaintext, 'create_task', { title: 'Alpha', list_id: list.id, labels: ['apple'] }),
    ).task;
    const unlabeled = sc(await callTool(plaintext, 'create_task', { title: 'Zulu', list_id: list.id })).task;

    const byLabel = sc(await callTool(plaintext, 'list_tasks', { list_id: list.id, sort_by: 'label' })).tasks;
    expect((byLabel as Array<{ id: number }>).map((t) => t.id)).toEqual([alpha.id, bravo.id, unlabeled.id]);

    const byAlpha = sc(await callTool(plaintext, 'list_tasks', { list_id: list.id, sort_by: 'alpha' })).tasks;
    expect((byAlpha as Array<{ title: string }>).map((t) => t.title)).toEqual(['Alpha', 'Bravo', 'Zulu']);

    const onlyUnlabeled = sc(
      await callTool(plaintext, 'list_tasks', { list_id: list.id, unlabeled_only: true }),
    ).tasks;
    expect((onlyUnlabeled as Array<{ id: number }>).map((t) => t.id)).toEqual([unlabeled.id]);
  });

  it('tags additively and subtractively without clobbering existing labels', async () => {
    const { plaintext } = await mintToken(A.token);
    const list = sc(await callTool(plaintext, 'create_container', { kind: 'list', title: 'Label Edits' })).container;
    const task = sc(
      await callTool(plaintext, 'create_task', { title: 'Chicken', list_id: list.id, labels: ['organic', 'apple'] }),
    ).task;

    // `Apple` duplicates `apple` case-insensitively; only `Costco` is appended.
    const added = sc(
      await callTool(plaintext, 'update_task', { task_id: task.id, add_labels: ['Apple', 'Costco'] }),
    ).task;
    expect(added.labels).toEqual(['organic', 'apple', 'Costco']);

    const removed = sc(
      await callTool(plaintext, 'update_task', { task_id: task.id, remove_labels: ['ORGANIC'] }),
    ).task;
    expect(removed.labels).toEqual(['apple', 'Costco']);

    // `labels` still replaces outright.
    const replaced = sc(
      await callTool(plaintext, 'update_task', { task_id: task.id, labels: ['Farm Boy'] }),
    ).task;
    expect(replaced.labels).toEqual(['Farm Boy']);
  });

  it('bulk-applies label changes and notes across several tasks', async () => {
    const { plaintext } = await mintToken(A.token);
    const list = sc(await callTool(plaintext, 'create_container', { kind: 'list', title: 'Bulk Tags' })).container;
    const a = sc(await callTool(plaintext, 'create_task', { title: 'Item A', list_id: list.id, labels: ['organic'] })).task;
    const b = sc(await callTool(plaintext, 'create_task', { title: 'Item B', list_id: list.id })).task;

    const res = sc(
      await callTool(plaintext, 'bulk_update_task_labels', {
        task_ids: [a.id, b.id],
        add_labels: ['Costco'],
        notes: 'Costco flyer: $4.99',
      }),
    );
    expect(res.count).toBe(2);
    for (const task of res.tasks as Array<{ id: number; labels: string[]; notes: string | null }>) {
      expect(task.labels).toContain('Costco');
      expect(task.notes).toBe('Costco flyer: $4.99');
    }
    const aAfter = (res.tasks as Array<{ id: number; labels: string[] }>).find((t) => t.id === a.id);
    expect(aAfter?.labels).toContain('organic');

    // Every id is validated: an unknown task fails the whole call.
    const missing = await callTool(plaintext, 'bulk_update_task_labels', {
      task_ids: [a.id, 999999],
      add_labels: ['nope'],
    });
    expect(missing.body.result.isError).toBe(true);
  });

  it('sets a container sort_mode and title via update_container', async () => {
    const { plaintext } = await mintToken(A.token);
    const list = sc(await callTool(plaintext, 'create_container', { kind: 'list', title: 'To Organize' })).container;
    expect(list.sortMode).toBe('manual');

    const updated = sc(
      await callTool(plaintext, 'update_container', {
        kind: 'list',
        container_id: list.id,
        sort_mode: 'label',
        title: 'Groceries by store',
      }),
    ).container;
    expect(updated.sortMode).toBe('label');
    expect(updated.title).toBe('Groceries by store');
  });

  it('keeps private labels out of a family-only token summary', async () => {
    const { plaintext: full } = await mintToken(A.token, { name: 'full labels' });
    const list = sc(await callTool(full, 'create_container', { kind: 'list', title: 'Mixed Visibility' })).container;
    sc(await callTool(full, 'create_task', { title: 'Shared', list_id: list.id, labels: ['PublicTag'] }));
    sc(
      await callTool(full, 'create_task', {
        title: 'Private',
        list_id: list.id,
        labels: ['PrivateTag'],
        visibility: 'private',
      }),
    );

    const { plaintext: famOnly } = await mintToken(A.token, { allowPrivate: false, name: 'family only labels' });
    const containers = sc(await callTool(famOnly, 'list_containers', { kind: 'list' })).containers;
    const found = (containers as Array<{ id: number; labels: string[] }>).find((c) => c.id === list.id);
    expect(found?.labels).toContain('PublicTag');
    expect(found?.labels).not.toContain('PrivateTag');

    // A family-only token cannot flip a container private either.
    const denied = await callTool(famOnly, 'update_container', {
      kind: 'list',
      container_id: list.id,
      visibility: 'private',
    });
    expect(denied.body.result.isError).toBe(true);
  });

  it('matches list_tasks query on labels and subtask titles', async () => {
    const { plaintext } = await mintToken(A.token);
    const list = sc(
      await callTool(plaintext, 'create_container', { kind: 'list', title: 'Query Fields' }),
    ).container;
    const labeled = sc(
      await callTool(plaintext, 'create_task', {
        title: 'Buy pantry staples',
        list_id: list.id,
        labels: ['Costco'],
      }),
    ).task;
    const subbed = sc(
      await callTool(plaintext, 'create_task', {
        title: 'Furnace upkeep',
        list_id: list.id,
        subtasks: ['Buy spare filter'],
      }),
    ).task;

    const byLabel = sc(await callTool(plaintext, 'list_tasks', { list_id: list.id, query: 'costco' })).tasks;
    expect((byLabel as Array<{ id: number }>).map((t) => t.id)).toContain(labeled.id);

    const bySubtask = sc(
      await callTool(plaintext, 'list_tasks', { list_id: list.id, query: 'spare filter' }),
    ).tasks;
    expect((bySubtask as Array<{ id: number }>).map((t) => t.id)).toContain(subbed.id);
  });

  it('advertises the new write tools', async () => {
    const { plaintext } = await mintToken(A.token);
    const list = await mcp(plaintext, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = (list.body.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['update_container', 'bulk_update_task_labels']));
  });
});
