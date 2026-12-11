// src/triage.test.ts
// The board triage, task feedback, column-role and spending-summary feature:
//
//   - migration v7 (board_columns.role + task_comments)
//   - column-role completion/rejected semantics on the API
//   - task comment CRUD with the same privacy boundary as tasks
//   - bootstrap commentCount / latestComment (strictly visibility-filtered)
//   - family export/restore round-tripping column roles and comments
//   - the built-in Gift Research & Shopping Board template
//   - the MCP triage tools (comments, columns, labels facets, spend summary)
import { describe, it, expect, beforeAll } from 'vitest';
import app from './server';

const PROTOCOL_VERSION = '2025-06-18';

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
  return { token: res.body.token, userId: res.body.user.id, email, familyId: me.body.family.id };
}

async function mintToken(
  jwt: string,
  options: { name?: string; scopes?: Array<'read' | 'write'>; allowPrivate?: boolean } = {},
): Promise<string> {
  const res = await req('POST', '/api/v1/mcp/tokens', { token: jwt, body: options });
  expect(res.status).toBe(201);
  return res.body.token;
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

/** Call an MCP tool and return its structured content (or the raw error result). */
async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await mcp(token, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  return res.body.result.structuredContent ?? res.body.result;
}

const A = {} as Account;
const B = {} as Account;

const created: Record<string, any> = {};

async function columnIdByTitle(projectId: number, title: string): Promise<number> {
  const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
  const project = boot.body.projects.find((p: any) => p.id === projectId);
  return project.columns.find((c: any) => c.title === title).id;
}

describe('board triage, feedback & spending summaries', () => {
  beforeAll(async () => {
    Object.assign(A, await register('triage-owner@example.com', 'Tess', 'Owner'));
    Object.assign(B, await register('triage-member@example.com', 'Nate', 'Member'));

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

    // Create a household custom field ("Cost", currency) in Settings, then attach
    // it to the Gift Research project. Other projects do NOT have it attached.
    const costField = await req('POST', '/api/v1/custom-fields', {
      token: A.token,
      body: { name: 'Cost', fieldType: 'currency', visibility: 'family' },
    });
    expect(costField.status).toBe(201);
    created.costFieldId = costField.body.customField.id;
    expect(costField.body.customField.key).toBe('cost');

    // A private custom field owned by A (invisible to B, cannot attach to family projects).
    const privField = await req('POST', '/api/v1/custom-fields', {
      token: A.token,
      body: { name: 'Secret Budget', fieldType: 'currency', visibility: 'private' },
    });
    expect(privField.status).toBe(201);
    created.privateFieldId = privField.body.customField.id;

    // A family gift board with an explicit completion and rejected lane.
    const project = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: {
        title: 'Gift Research',
        visibility: 'family',
        defaultView: 'board',
        sortMode: 'label',
        customFieldIds: [created.costFieldId],
        columns: [
          { title: 'Proposed', role: 'default', position: 0 },
          { title: 'Accepted', role: 'default', position: 1 },
          { title: 'Purchased', role: 'done', position: 2 },
          { title: 'Rejected', role: 'rejected', position: 3 },
        ],
      },
    });
    expect(project.status).toBe(201);
    created.projectId = project.body.project.id;
    created.proposedId = await columnIdByTitle(created.projectId, 'Proposed');
    created.acceptedId = await columnIdByTitle(created.projectId, 'Accepted');
    created.purchasedId = await columnIdByTitle(created.projectId, 'Purchased');
    created.rejectedId = await columnIdByTitle(created.projectId, 'Rejected');

    const lamp = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: {
        title: 'Cozy reading lamp',
        projectId: created.projectId,
        columnId: created.proposedId,
        labels: ['for:Mom', 'store:Local'],
        customFields: { [String(created.costFieldId)]: 65 },
        notes: 'Warm dimmable light. See https://example.com/lamp for details.',
      },
    });
    expect(lamp.status).toBe(201);
    created.lampId = lamp.body.task.id;
    expect(lamp.body.task.customFields[String(created.costFieldId)]).toBe(65);

    const vest = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: {
        title: 'Trail running vest',
        projectId: created.projectId,
        columnId: created.acceptedId,
        labels: ['for:Alex', 'store:Amazon'],
        customFields: { cost: 120.5 },
      },
    });
    expect(vest.status).toBe(201);
    created.vestId = vest.body.task.id;
    expect(vest.body.task.customFields[String(created.costFieldId)]).toBe(120.5);

    // A private project + task, invisible to B.
    const priv = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: { title: 'Private Startup', visibility: 'private', defaultView: 'board' },
    });
    created.privateProjectId = priv.body.project.id;
    const privTask = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Secret acquisition', projectId: created.privateProjectId },
    });
    created.privateTaskId = privTask.body.task.id;
  });

  // ── Migration + bootstrap surfaces ───────────────────────────────────────

  it('exposes column role and task comment fields on bootstrap', async () => {
    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const project = boot.body.projects.find((p: any) => p.id === created.projectId);
    const byTitle = Object.fromEntries(project.columns.map((c: any) => [c.title, c.role]));
    expect(byTitle).toEqual({
      Proposed: 'default',
      Accepted: 'default',
      Purchased: 'done',
      Rejected: 'rejected',
    });

    const lamp = boot.body.tasks.find((t: any) => t.id === created.lampId);
    expect(lamp.commentCount).toBe(0);
    expect(lamp.latestComment).toBe(null);
    expect(lamp.customFields[String(created.costFieldId)]).toBe(65);
    expect(lamp.labels).not.toContain('price:$65');
  });

  // ── Column role semantics ────────────────────────────────────────────────

  it('completes a card moved to a `done` lane and reopens it on the way out', async () => {
    const moved = await req('PATCH', `/api/v1/tasks/${created.lampId}`, {
      token: A.token,
      body: { columnId: created.purchasedId },
    });
    expect(moved.body.task.completed).toBe(true);

    const back = await req('PATCH', `/api/v1/tasks/${created.lampId}`, {
      token: A.token,
      body: { columnId: created.acceptedId },
    });
    expect(back.body.task.completed).toBe(false);
  });

  it('never marks a card complete in a `rejected` lane, even when asked', async () => {
    const rejected = await req('PATCH', `/api/v1/tasks/${created.lampId}`, {
      token: A.token,
      body: { columnId: created.rejectedId, completed: true },
    });
    expect(rejected.body.task.completed).toBe(false);
    expect(rejected.body.task.columnId).toBe(created.rejectedId);

    // And a completed card dropped into Rejected is reopened.
    const toPurchased = await req('PATCH', `/api/v1/tasks/${created.lampId}`, {
      token: A.token,
      body: { columnId: created.purchasedId },
    });
    expect(toPurchased.body.task.completed).toBe(true);
    const toRejected = await req('PATCH', `/api/v1/tasks/${created.lampId}`, {
      token: A.token,
      body: { columnId: created.rejectedId },
    });
    expect(toRejected.body.task.completed).toBe(false);
  });

  // ── Comments CRUD + privacy ──────────────────────────────────────────────

  it('appends and reads task comments in chronological order, recording activity', async () => {
    const first = await req('POST', `/api/v1/tasks/${created.lampId}/comments`, {
      token: A.token,
      body: { body: 'She already owns a heated mug — stick to books.', transition: 'Proposed → Rejected' },
    });
    expect(first.status).toBe(201);
    expect(first.body.comment.authorKind).toBe('user');
    expect(first.body.comment.transition).toBe('Proposed → Rejected');

    const second = await req('POST', `/api/v1/tasks/${created.lampId}/comments`, {
      token: A.token,
      body: { body: 'Outdoor gear over $75 is a no.', authorKind: 'agent' },
    });
    expect(second.body.comment.authorKind).toBe('agent');

    const list = await req('GET', `/api/v1/tasks/${created.lampId}/comments`, { token: A.token });
    expect(list.status).toBe(200);
    expect(list.body.comments.map((c: any) => c.body)).toEqual([
      'She already owns a heated mug — stick to books.',
      'Outdoor gear over $75 is a no.',
    ]);

    // Bootstrap carries the count and the latest comment for the visible task.
    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const lamp = boot.body.tasks.find((t: any) => t.id === created.lampId);
    expect(lamp.commentCount).toBe(2);
    expect(lamp.latestComment.body).toBe('Outdoor gear over $75 is a no.');

    // The activity stream recorded the comment.
    const activity = await req('GET', '/api/v1/activity?action=task.commented', { token: A.token });
    expect(activity.body.events.some((e: any) => e.entityId === String(created.lampId))).toBe(true);

    // Delete works and is reflected on the next read.
    const del = await req('DELETE', `/api/v1/comments/${second.body.comment.id}`, { token: A.token });
    expect(del.status).toBe(200);
    const after = await req('GET', `/api/v1/tasks/${created.lampId}/comments`, { token: A.token });
    expect(after.body.comments).toHaveLength(1);

    // Seed one back for downstream MCP assertions.
    await req('POST', `/api/v1/tasks/${created.lampId}/comments`, {
      token: A.token,
      body: { body: 'Books and board games are safe bets.', authorKind: 'agent' },
    });
  });

  it('hides a private task’s comments from another family member', async () => {
    const ownerPost = await req('POST', `/api/v1/tasks/${created.privateTaskId}/comments`, {
      token: A.token,
      body: { body: 'Do not discuss this yet.' },
    });
    expect(ownerPost.status).toBe(201);

    // B cannot read, write, or delete comments on A's private task.
    expect((await req('GET', `/api/v1/tasks/${created.privateTaskId}/comments`, { token: B.token })).status).toBe(404);
    expect(
      (
        await req('POST', `/api/v1/tasks/${created.privateTaskId}/comments`, {
          token: B.token,
          body: { body: 'sneaky' },
        })
      ).status,
    ).toBe(404);
    expect((await req('DELETE', `/api/v1/comments/${ownerPost.body.comment.id}`, { token: B.token })).status).toBe(404);

    // The private task is absent from B's bootstrap entirely.
    const boot = await req('GET', '/api/v1/bootstrap', { token: B.token });
    expect(boot.body.tasks.find((t: any) => t.id === created.privateTaskId)).toBeUndefined();
  });

  it('404s comments on an unknown task and validates the body', async () => {
    expect((await req('GET', '/api/v1/tasks/999999/comments', { token: A.token })).status).toBe(404);
    const empty = await req('POST', `/api/v1/tasks/${created.lampId}/comments`, {
      token: A.token,
      body: { body: '' },
    });
    expect(empty.status).toBe(400);
  });

  // ── Export / restore ─────────────────────────────────────────────────────

  it('round-trips column roles and comments through export and restore', async () => {
    const exported = await req('GET', `/api/v1/families/${A.familyId}/export`, { token: A.token });
    expect(exported.status).toBe(200);
    const payload = exported.body;
    const purchased = payload.columns.find((c: any) => c.title === 'Purchased');
    expect(purchased.role).toBe('done');
    const rejected = payload.columns.find((c: any) => c.title === 'Rejected');
    expect(rejected.role).toBe('rejected');
    expect(payload.comments.length).toBeGreaterThanOrEqual(2);
    expect(payload.counts.comments).toBe(payload.comments.length);
    const exportedLamp = payload.tasks.find((t: any) => t.id === created.lampId);
    expect(exportedLamp.customFields[String(created.costFieldId)]).toBe(65);

    const restored = await req('POST', `/api/v1/families/${A.familyId}/restore`, {
      token: A.token,
      body: payload,
    });
    expect(restored.status).toBe(200);
    expect(restored.body.restored.comments).toBe(payload.comments.length);

    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const project = boot.body.projects.find((p: any) => p.id === created.projectId);
    expect(project.columns.find((c: any) => c.title === 'Purchased').role).toBe('done');
    const lamp = boot.body.tasks.find((t: any) => t.id === created.lampId);
    expect(lamp.commentCount).toBe(payload.comments.filter((c: any) => c.taskId === created.lampId).length);
    expect(lamp.customFields[String(created.costFieldId)]).toBe(65);
  });

  it('enforces custom field privacy and rejects attaching private fields to family containers', async () => {
    // B does not see A's private custom field.
    const bootB = await req('GET', '/api/v1/bootstrap', { token: B.token });
    expect(bootB.body.customFields.find((f: any) => f.id === created.privateFieldId)).toBeUndefined();
    expect(bootB.body.customFields.find((f: any) => f.id === created.costFieldId)).toBeTruthy();

    // Attaching a private custom field to a family project is rejected (400).
    const bad = await req('PATCH', `/api/v1/projects/${created.projectId}`, {
      token: A.token,
      body: { customFieldIds: [created.costFieldId, created.privateFieldId] },
    });
    expect(bad.status).toBe(400);

    // Deleting a custom field cleans up container attachments and task values.
    const tmp = await req('POST', '/api/v1/custom-fields', {
      token: A.token,
      body: { name: 'Store', fieldType: 'text', visibility: 'family' },
    });
    expect(tmp.status).toBe(201);
    const tmpId = tmp.body.customField.id;
    await req('PATCH', `/api/v1/projects/${created.projectId}`, {
      token: A.token,
      body: { customFieldIds: [created.costFieldId, tmpId] },
    });
    await req('PATCH', `/api/v1/tasks/${created.lampId}`, {
      token: A.token,
      body: { customFields: { [String(tmpId)]: 'Local Shop' } },
    });
    const del = await req('DELETE', `/api/v1/custom-fields/${tmpId}`, { token: A.token });
    expect(del.status).toBe(200);
    const afterBoot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const proj = afterBoot.body.projects.find((p: any) => p.id === created.projectId);
    expect(proj.customFieldIds).toEqual([created.costFieldId]);
    const lamp = afterBoot.body.tasks.find((t: any) => t.id === created.lampId);
    expect(lamp.customFields[String(tmpId)]).toBeUndefined();
  });

  it('filters comments out of a non-owner export for private tasks', async () => {
    const exported = await req('GET', `/api/v1/families/${A.familyId}/export`, { token: B.token });
    expect(exported.status).toBe(200);
    expect(exported.body.scope).toBe('visible');
    // A's private task (and its comment) never appear for B.
    expect(exported.body.tasks.find((t: any) => t.id === created.privateTaskId)).toBeUndefined();
    expect(exported.body.comments.find((c: any) => c.taskId === created.privateTaskId)).toBeUndefined();
  });

  // ── Built-in gallery template ────────────────────────────────────────────

  it('ships the Gift Research & Shopping Board with role-carrying columns', async () => {
    const res = await req('GET', '/api/v1/templates/builtin:gift-shopping-board', { token: A.token });
    expect(res.status).toBe(200);
    const roles = Object.fromEntries(res.body.template.blueprint.columns.map((c: any) => [c.title, c.role]));
    expect(roles).toEqual({ Proposed: 'default', Accepted: 'default', Purchased: 'done', Rejected: 'rejected' });

    const inst = await req('POST', '/api/v1/templates/builtin:gift-shopping-board/instantiate', {
      token: A.token,
      body: { title: 'Christmas 2026', visibility: 'family' },
    });
    expect(inst.status).toBe(201);
    const roleByTitle = Object.fromEntries(inst.body.container.columns.map((c: any) => [c.title, c.role]));
    expect(roleByTitle.Purchased).toBe('done');
    expect(roleByTitle.Rejected).toBe('rejected');
    // The illustrative cards carry the for:/store: convention and a custom Cost field.
    expect(inst.body.container.customFieldIds).toContain(created.costFieldId);
    const momGift = inst.body.tasks.find((t: any) => t.labels.includes('for:Mom'));
    expect(momGift).toBeTruthy();
    expect(momGift.customFields[String(created.costFieldId)]).toBe(65);
    expect(momGift.labels).not.toContain('price:$65');
  });

  // ── MCP tools ────────────────────────────────────────────────────────────

  describe('MCP triage tools', () => {
    let token: string;
    let familyOnlyToken: string;

    beforeAll(async () => {
      token = await mintToken(A.token, { scopes: ['read', 'write'], allowPrivate: true });
      familyOnlyToken = await mintToken(A.token, { scopes: ['read', 'write'], allowPrivate: false });
    });

    it('advertises the new triage tools', async () => {
      const res = await mcp(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const names = (res.body.result.tools as Array<{ name: string }>).map((t) => t.name);
      expect(names).toEqual(
        expect.arrayContaining([
          'list_custom_fields',
          'create_custom_field',
          'update_custom_field',
          'delete_custom_field',
          'list_task_comments',
          'add_task_comment',
          'manage_columns',
          'summarize_container',
          'move_task_column',
          'list_tasks',
        ]),
      );
    });

    it('lists and adds comments, defaulting author_kind to agent', async () => {
      const listed = await callTool(token, 'list_task_comments', { task_id: created.lampId });
      expect(listed.count).toBeGreaterThanOrEqual(1);

      const added = await callTool(token, 'add_task_comment', {
        task_id: created.lampId,
        body: 'Preference: prefer experiences over things next time.',
        transition: 'Proposed → Purchased',
      });
      expect(added.comment.authorKind).toBe('agent');
      expect(added.comment.transition).toBe('Proposed → Purchased');
    });

    it('moves a card and leaves a note in one call', async () => {
      const moved = await callTool(token, 'move_task_column', {
        task_id: created.vestId,
        column_title: 'Purchased',
        comment: 'Bought during the sale — $120.',
      });
      expect(moved.task.completed).toBe(true);
      expect(moved.comment.transition).toBe('Accepted → Purchased');
      expect(moved.comment.body).toBe('Bought during the sale — $120.');
    });

    it('manages columns (add / update / delete)', async () => {
      const added = await callTool(token, 'manage_columns', {
        kind: 'project',
        container_id: created.projectId,
        action: 'add',
        title: 'Gifted',
        role: 'default',
      });
      expect(added.column.role).toBe('default');

      const updated = await callTool(token, 'manage_columns', {
        kind: 'project',
        container_id: created.projectId,
        action: 'update',
        column_id: added.column.id,
        title: 'Given',
        role: 'done',
      });
      expect(updated.column.title).toBe('Given');
      expect(updated.column.role).toBe('done');

      const deleted = await callTool(token, 'manage_columns', {
        kind: 'project',
        container_id: created.projectId,
        action: 'delete',
        column_id: added.column.id,
      });
      expect(deleted.deleted).toBe(added.column.id);
    });

    it('filters tasks by column_title, faceted labels and label_prefix', async () => {
      const rejected = await callTool(token, 'list_tasks', {
        project_id: created.projectId,
        column_title: 'Rejected',
      });
      // The lamp sits in Rejected after the REST role tests.
      expect(rejected.tasks.map((t: any) => t.id)).toContain(created.lampId);

      const forMomAmazon = await callTool(token, 'list_tasks', {
        project_id: created.projectId,
        labels: ['for:Mom', 'store:Amazon'],
      });
      // AND across keys: nothing is both for:Mom and store:Amazon.
      expect(forMomAmazon.tasks).toHaveLength(0);

      const forMomLocal = await callTool(token, 'list_tasks', {
        project_id: created.projectId,
        labels: ['for:Mom', 'store:Local'],
      });
      expect(forMomLocal.tasks.map((t: any) => t.id)).toEqual([created.lampId]);

      const stores = await callTool(token, 'list_tasks', {
        project_id: created.projectId,
        label_prefix: 'store:',
      });
      expect(stores.count).toBeGreaterThanOrEqual(2);
    });

    it('embeds comment threads when include_comments is set', async () => {
      const withComments = await callTool(token, 'list_tasks', {
        project_id: created.projectId,
        include_comments: true,
        query: 'Cozy reading lamp',
      });
      expect(withComments.tasks[0].comments.length).toBeGreaterThanOrEqual(2);
    });

    it('summarizes per-column and per-facet spend from attached currency custom field with missing-metadata flags', async () => {
      const summary = await callTool(token, 'summarize_container', {
        kind: 'project',
        container_id: created.projectId,
        facet_key: 'for',
      });
      expect(summary.facet_key).toBe('for');
      expect(summary.sumField.key).toBe('cost');
      expect(summary.task_count).toBeGreaterThanOrEqual(2);
      // Purchased holds the $120.50 vest.
      expect(summary.byColumn.Purchased.total).toBe(120.5);
      expect(summary.byColumn.Purchased.priced_count).toBe(1);
      // Per-recipient rollup knows about Mom.
      expect(summary.byFacet.Mom).toBeTruthy();
      expect(summary.byFacet.Mom.Rejected.total).toBe(65);
      expect(Array.isArray(summary.missingFieldTaskIds)).toBe(true);
      expect(summary.recentFeedback.length).toBeGreaterThanOrEqual(1);
    });

    it('sets and clears custom field values through MCP by field name/key/id', async () => {
      const created2 = await callTool(token, 'create_task', {
        title: 'Bike helmet',
        project_id: created.projectId,
        column_id: created.proposedId,
        labels: ['for:Alex', 'store:Local'],
        custom_fields: { Cost: 89.99 },
      });
      expect(created2.task.customFields[String(created.costFieldId)]).toBe(89.99);

      const cleared = await callTool(token, 'update_task', {
        task_id: created2.task.id,
        custom_fields: { cost: null },
      });
      expect(cleared.task.customFields[String(created.costFieldId)]).toBeUndefined();
    });

    it('enforces allowPrivate: a family-only token cannot see private containers or private custom fields', async () => {
      const hidden = await callTool(familyOnlyToken, 'summarize_container', {
        kind: 'project',
        container_id: created.privateProjectId,
      });
      expect(hidden.isError).toBe(true);

      const comments = await callTool(familyOnlyToken, 'list_task_comments', {
        task_id: created.privateTaskId,
      });
      expect(comments.isError).toBe(true);

      const fields = await callTool(familyOnlyToken, 'list_custom_fields', {});
      expect(fields.customFields.find((f: any) => f.id === created.privateFieldId)).toBeUndefined();
    });

    it('creates, attaches, lists, and deletes custom fields through MCP', async () => {
      const cf = await callTool(token, 'create_custom_field', {
        name: 'Size',
        field_type: 'text',
        visibility: 'family',
      });
      expect(cf.customField.key).toBe('size');

      const plain = await callTool(token, 'create_container', {
        kind: 'project',
        title: 'Plain Project',
        visibility: 'family',
      });
      expect(plain.container.customFieldIds).toEqual([]);

      const attached = await callTool(token, 'update_container', {
        kind: 'project',
        container_id: plain.container.id,
        custom_field_ids: [cf.customField.id],
      });
      expect(attached.container.customFieldIds).toEqual([cf.customField.id]);

      const listed = await callTool(token, 'list_containers', { kind: 'project' });
      const found = listed.containers.find((c: any) => c.id === plain.container.id);
      expect(found.customFieldIds).toEqual([cf.customField.id]);

      const del = await callTool(token, 'delete_custom_field', { field_id: cf.customField.id });
      expect(del.deleted).toBe(cf.customField.id);
    });

    it('instantiates builtin:gift-shopping-board with Cost custom field and snapshots it back', async () => {
      const inst = await req('POST', '/api/v1/templates/builtin%3Agift-shopping-board/instantiate', {
        token: A.token,
        body: { title: 'Gift Board Fields Check', visibility: 'private' },
      });
      expect(inst.status).toBe(201);
      expect(inst.body.container.customFieldIds).toContain(created.costFieldId);

      const saved = await req('POST', '/api/v1/templates/from-container', {
        token: A.token,
        body: {
          containerKind: 'project',
          containerId: inst.body.container.id,
          title: 'Saved Gift Board',
          visibility: 'private',
        },
      });
      expect(saved.status).toBe(201);
      expect(saved.body.template.blueprint.customFields).toEqual([
        { key: 'cost', name: 'Cost', fieldType: 'currency' },
      ]);
    });

    it('refuses writes from a read-only token', async () => {
      const readToken = await mintToken(A.token, { scopes: ['read'], allowPrivate: true });
      const res = await callTool(readToken, 'add_task_comment', {
        task_id: created.lampId,
        body: 'should not land',
      });
      expect(res.isError).toBe(true);
    });
  });

  it('accepts a v1 export with no comments or roles (backwards compatible)', async () => {
    // Hand-written v1 payload: no `comments`, no column `role`. Restore must
    // fill the defaults rather than reject the file. Runs last because restore
    // replaces the workspace.
    const legacy = {
      format: 'criblist-family-export',
      version: 1,
      scope: 'full',
      family: { id: A.familyId, name: 'Legacy', timezone: 'UTC' },
      members: [],
      templates: [],
      projects: [
        {
          id: 500,
          title: 'Legacy Project',
          visibility: 'family',
          ownerUserId: A.userId,
          defaultView: 'board',
          position: 0,
        },
      ],
      lists: [],
      columns: [
        { id: 501, projectId: 500, title: 'To Do', position: 0 },
        { id: 502, projectId: 500, title: 'Done', position: 1 },
      ],
      tasks: [
        { id: 503, projectId: 500, columnId: 502, title: 'Legacy task', visibility: 'family', ownerUserId: A.userId },
      ],
    };
    const res = await req('POST', `/api/v1/families/${A.familyId}/restore`, {
      token: A.token,
      body: legacy,
    });
    expect(res.status).toBe(200);
    expect(res.body.restored.comments).toBe(0);

    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const col = boot.body.columns.find((c: any) => c.id === 501);
    expect(col.role).toBe('default');
    const proj = boot.body.projects.find((p: any) => p.id === 500);
    expect(proj.customFieldIds).toEqual([]);
  });
});
