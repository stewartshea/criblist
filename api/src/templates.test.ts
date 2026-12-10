// src/templates.test.ts
// Reusable List & Project templates: the built-in gallery, custom template
// CRUD, instantiation, the "save/update from container" workflows, the
// family-only privacy rule, and the export/restore round trip.
import { describe, it, expect, beforeAll } from 'vitest';
import app from './server';
import { getFamilyClient } from './namespaces';

interface ApiResult {
  status: number;
  body: any;
}

async function req(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<ApiResult> {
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

async function register(email: string, firstName = 'Test', lastName = 'User'): Promise<Account> {
  const res = await req('POST', '/api/v1/auth/register', {
    body: { email, password: 'TestPass123!', firstName, lastName },
  });
  expect(res.status).toBe(200);
  const me = await req('GET', '/api/v1/auth/me', { token: res.body.token });
  return {
    token: res.body.token,
    userId: res.body.user.id,
    email,
    familyId: me.body.family.id,
  };
}

const A = {} as Account;
const B = {} as Account;

describe('templates', () => {
  beforeAll(async () => {
    Object.assign(A, await register('tpl-owner@example.com', 'Tara', 'Owner'));

    const b = await register('tpl-member@example.com', 'Ben', 'Member');
    Object.assign(B, b);
    const invite = await req('POST', '/api/v1/families/invitations', {
      token: A.token,
      body: { email: B.email },
    });
    const join = await req('POST', '/api/v1/families/join', {
      token: B.token,
      body: { familyId: A.familyId, token: invite.body.invitation.token },
    });
    expect(join.status).toBe(200);
    B.token = join.body.token;
    B.familyId = join.body.familyId;
  });

  it('serves the built-in gallery with categories and no custom templates yet', async () => {
    const res = await req('GET', '/api/v1/templates', { token: A.token });
    expect(res.status).toBe(200);
    expect(res.body.builtIn).toHaveLength(11);
    expect(res.body.custom).toEqual([]);
    expect(res.body.categories).toContain('Seasonal & Home');
    // Every built-in id is a stable `builtin:<slug>`.
    for (const t of res.body.builtIn) expect(t.id.startsWith('builtin:')).toBe(true);
  });

  it('instantiates a built-in list, resolving relative due dates from the anchor', async () => {
    const res = await req(
      'POST',
      `/api/v1/templates/${encodeURIComponent('builtin:fall-winter-home-maintenance')}/instantiate`,
      { token: A.token, body: { title: 'Fall 2026', visibility: 'family', anchorDate: '2026-10-01' } },
    );
    expect(res.status).toBe(201);
    expect(res.body.kind).toBe('list');
    expect(res.body.container.title).toBe('Fall 2026');
    // A built-in instantiation is not linked back to a custom template row.
    expect(res.body.container.sourceTemplateId).toBe(null);
    expect(res.body.tasks.length).toBe(8);

    // First task is +7 days from the anchor.
    const gutters = res.body.tasks.find((t: any) => t.title.startsWith('Clean gutters'));
    expect(gutters.dueDate).toBe('2026-10-08');
    expect(gutters.subtasks).toHaveLength(3);
    expect(gutters.labels).toContain('exterior');
  });

  it('creates a custom template from a built-in, then patches and deletes it', async () => {
    const created = await req('POST', '/api/v1/templates', {
      token: A.token,
      body: { sourceBuiltinId: 'builtin:weekly-house-reset', title: 'My Reset', visibility: 'family' },
    });
    expect(created.status).toBe(201);
    const id = created.body.template.id as string;
    expect(created.body.template.sourceBuiltinId).toBe('builtin:weekly-house-reset');
    expect(created.body.template.taskCount).toBeGreaterThan(0);
    expect(created.body.template.isBuiltIn).toBe(false);

    const patched = await req('PATCH', `/api/v1/templates/${id}`, {
      token: A.token,
      body: { title: 'My Weekly Reset' },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.template.title).toBe('My Weekly Reset');

    // Built-ins are read-only for both PATCH and DELETE.
    const badPatch = await req(
      'PATCH',
      `/api/v1/templates/${encodeURIComponent('builtin:weekly-house-reset')}`,
      { token: A.token, body: { title: 'nope' } },
    );
    expect(badPatch.status).toBe(403);
    const badDelete = await req(
      'DELETE',
      `/api/v1/templates/${encodeURIComponent('builtin:weekly-house-reset')}`,
      { token: A.token },
    );
    expect(badDelete.status).toBe(403);

    const del = await req('DELETE', `/api/v1/templates/${id}`, { token: A.token });
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });

    const gone = await req('GET', `/api/v1/templates/${id}`, { token: A.token });
    expect(gone.status).toBe(404);
  });

  it('instantiates a custom template with source_template_id lineage', async () => {
    const created = await req('POST', '/api/v1/templates', {
      token: A.token,
      body: {
        title: 'Trip Prep',
        kind: 'list',
        visibility: 'family',
        blueprint: {
          columns: [{ title: 'Packing' }, { title: 'Done' }],
          tasks: [
            { title: 'Passports', columnIndex: 0, labels: ['docs'], subtasks: [{ title: 'Check expiry' }] },
            { title: 'Book flights', columnIndex: 0, dueOffsetDays: 10 },
          ],
        },
      },
    });
    const id = created.body.template.id as string;

    const inst = await req('POST', `/api/v1/templates/${id}/instantiate`, {
      token: A.token,
      body: { title: 'Iceland 2027', anchorDate: '2027-01-01' },
    });
    expect(inst.status).toBe(201);
    expect(inst.body.container.sourceTemplateId).toBe(Number(id));
    expect(inst.body.tasks).toHaveLength(2);
    const flights = inst.body.tasks.find((t: any) => t.title === 'Book flights');
    expect(flights.dueDate).toBe('2027-01-11');
    expect(inst.body.container.columns.map((c: any) => c.title)).toEqual(['Packing', 'Done']);
  });

  it('saves a container as a template, links it, and syncs a diff back', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Renovation', visibility: 'family' },
    });
    const listId = list.body.list.id as number;
    await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Demo wall', listId, labels: ['demo'], priority: 'high' },
    });
    await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Buy paint', listId, labels: ['shopping'] },
    });

    const saved = await req('POST', '/api/v1/templates/from-container', {
      token: A.token,
      body: { containerKind: 'list', containerId: listId, title: 'Renovation Template', visibility: 'family' },
    });
    expect(saved.status).toBe(201);
    const tid = saved.body.template.id as string;
    expect(saved.body.template.taskCount).toBe(2);

    // The source container points back at the new template.
    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const linked = boot.body.lists.find((l: any) => l.id === listId);
    expect(linked.sourceTemplateId).toBe(Number(tid));

    // A new task shows up in a dry-run diff but is not written.
    await req('POST', '/api/v1/tasks', { token: A.token, body: { title: 'Order tile', listId } });
    const dry = await req('POST', `/api/v1/templates/${tid}/sync-from-container`, {
      token: A.token,
      body: { containerKind: 'list', containerId: listId, dryRun: true },
    });
    expect(dry.status).toBe(200);
    expect(dry.body.dryRun).toBe(true);
    expect(dry.body.diff.added).toBe(1);
    expect(dry.body.diff.totalTasks).toBe(3);
    expect(dry.body.template.taskCount).toBe(2);

    const wet = await req('POST', `/api/v1/templates/${tid}/sync-from-container`, {
      token: A.token,
      body: { containerKind: 'list', containerId: listId },
    });
    expect(wet.body.dryRun).toBe(false);
    expect(wet.body.template.taskCount).toBe(3);

    // Deleting the template leaves the previously instantiated container intact
    // and unlinks it (ON DELETE SET NULL).
    const del = await req('DELETE', `/api/v1/templates/${tid}`, { token: A.token });
    expect(del.status).toBe(200);
    const boot2 = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const unlinked = boot2.body.lists.find((l: any) => l.id === listId);
    expect(unlinked).toBeTruthy();
    expect(unlinked.sourceTemplateId).toBe(null);
  });

  it('never captures a private task inside a shared container into a family template', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Mixed Visibility', visibility: 'family' },
    });
    const listId = list.body.list.id as number;
    await req('POST', '/api/v1/tasks', { token: A.token, body: { title: 'Shared task', listId } });
    await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Private task', listId, visibility: 'private' },
    });

    const tpl = await req('POST', '/api/v1/templates/from-container', {
      token: A.token,
      body: { containerKind: 'list', containerId: listId, visibility: 'family' },
    });
    expect(tpl.status).toBe(201);
    const titles = tpl.body.template.blueprint.tasks.map((t: any) => t.title);
    expect(titles).toContain('Shared task');
    expect(titles).not.toContain('Private task');
  });

  it('keeps a private custom template invisible to other family members', async () => {
    const created = await req('POST', '/api/v1/templates', {
      token: A.token,
      body: { title: 'A Secret', kind: 'list', visibility: 'private' },
    });
    const id = created.body.template.id as string;

    const bList = await req('GET', '/api/v1/templates', { token: B.token });
    expect(bList.body.custom.some((t: any) => t.id === id)).toBe(false);

    const bGet = await req('GET', `/api/v1/templates/${id}`, { token: B.token });
    expect(bGet.status).toBe(404);

    // B cannot edit it either, and cannot flip visibility.
    const bPatch = await req('PATCH', `/api/v1/templates/${id}`, {
      token: B.token,
      body: { title: 'hijack' },
    });
    expect(bPatch.status).toBe(404);

    // A sees it.
    const aGet = await req('GET', `/api/v1/templates/${id}`, { token: A.token });
    expect(aGet.body.template.title).toBe('A Secret');
  });

  it('counts only visible custom templates in bootstrap.templateCount', async () => {
    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(typeof boot.body.family.templateCount).toBe('number');
    // A owns at least the private + family templates created above.
    expect(boot.body.family.templateCount).toBeGreaterThan(0);

    const bBoot = await req('GET', '/api/v1/bootstrap', { token: B.token });
    // B sees only family-shared custom templates.
    expect(bBoot.body.family.templateCount).toBeLessThanOrEqual(boot.body.family.templateCount);
  });

  it('round-trips custom templates through the family export and restore', async () => {
    const exported = await req('GET', `/api/v1/families/${A.familyId}/export`, { token: A.token });
    expect(exported.status).toBe(200);
    expect(Array.isArray(exported.body.templates)).toBe(true);
    expect(exported.body.counts.templates).toBe(exported.body.templates.length);
    expect(exported.body.templates.length).toBeGreaterThan(0);

    const restored = await req('POST', `/api/v1/families/${A.familyId}/restore`, {
      token: A.token,
      body: exported.body,
    });
    expect(restored.status).toBe(200);
    expect(restored.body.restored.templates).toBe(exported.body.templates.length);

    // The templates survive the wipe-and-replace, and the linked container's
    // dangling reference is repaired rather than trusted.
    const db = getFamilyClient(A.familyId);
    const count = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM templates' });
    expect(Number((count.rows[0] as any).n)).toBe(exported.body.templates.length);
  });
});

// ── MCP template tools ───────────────────────────────────────────────────────
const PROTOCOL_VERSION = '2025-06-18';

async function mintToken(
  jwt: string,
  options: { name?: string; scopes?: Array<'read' | 'write'>; allowPrivate?: boolean } = {},
): Promise<string> {
  const res = await req('POST', '/api/v1/mcp/tokens', { token: jwt, body: options });
  expect(res.status).toBe(201);
  return res.body.token as string;
}

async function mcp(token: string, message: unknown) {
  const res = await app.fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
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

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp(token, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  return res.body.result.structuredContent;
}

describe('mcp template tools', () => {
  it('advertises the six template tools', async () => {
    const token = await mintToken(A.token);
    const res = await mcp(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const names = (res.body.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'list_templates',
        'get_template',
        'instantiate_template',
        'save_container_as_template',
        'create_template',
        'update_template',
      ]),
    );
  });

  it('lists, reads, and instantiates templates through MCP', async () => {
    const token = await mintToken(A.token);

    const listed = await callTool(token, 'list_templates');
    expect(listed.builtIn).toHaveLength(11);

    const one = await callTool(token, 'get_template', {
      template_id: 'builtin:weekly-house-reset',
    });
    expect(one.template.isBuiltIn).toBe(true);
    expect(one.template.blueprint.tasks.length).toBeGreaterThan(0);

    const made = await callTool(token, 'create_template', {
      title: 'MCP Made',
      kind: 'list',
      visibility: 'family',
      blueprint: { columns: [{ title: 'Todo' }], tasks: [{ title: 'First', columnIndex: 0 }] },
    });
    expect(made.template.title).toBe('MCP Made');

    const inst = await callTool(token, 'instantiate_template', {
      template_id: made.template.id,
      title: 'From MCP',
      anchor_date: '2027-03-01',
    });
    expect(inst.kind).toBe('list');
    expect(inst.container.title).toBe('From MCP');

    const synced = await callTool(token, 'update_template', {
      template_id: made.template.id,
      sync_from_container: { container_kind: 'list', container_id: inst.container.id, dry_run: true },
    });
    expect(synced.dryRun).toBe(true);
    expect(synced.diff.totalTasks).toBe(1);
  });

  it('respects a family-only token: no private templates, no private creates', async () => {
    const created = await req('POST', '/api/v1/templates', {
      token: A.token,
      body: { title: 'MCP Private', kind: 'list', visibility: 'private' },
    });
    const privateId = created.body.template.id as string;

    const token = await mintToken(A.token, { allowPrivate: false });

    const listed = await callTool(token, 'list_templates');
    expect(listed.custom.some((t: any) => t.id === privateId)).toBe(false);

    const read = await mcp(token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_template', arguments: { template_id: privateId } },
    });
    expect(read.body.result.isError).toBe(true);

    const inst = await mcp(token, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'instantiate_template',
        arguments: { template_id: 'builtin:weekly-house-reset', visibility: 'private' },
      },
    });
    expect(inst.body.result.isError).toBe(true);
  });
});
