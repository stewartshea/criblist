// src/server.test.ts
// End-to-end coverage of the workspace API, exercised through app.fetch (no
// real port). The four things this suite exists to protect:
//
//   1. Registration, login, and namespace isolation between families.
//   2. Creating family vs private lists/projects/tasks.
//   3. The privacy invariant: a family member can see and collaborate on
//      `family` items but never another member's `private` items.
//   4. Kanban mechanics: moving a card between columns and toggling subtasks.
import { describe, it, expect, beforeAll } from 'vitest';
import app from './server';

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
    // leave as text
  }
  return { status: res.status, body };
}

async function register(email: string, firstName: string, lastName: string): Promise<ApiResult> {
  return req('POST', '/api/v1/auth/register', { body: { email, password: 'TestPass123!', firstName, lastName } });
}

interface Account {
  token: string;
  userId: string;
  email: string;
  familyId: string;
}

const A = {} as Account;
const B = {} as Account;
const created: Record<string, any> = {};

describe('Criblist workspace API', () => {
  beforeAll(async () => {
    // ── Owner account ──────────────────────────────────────────────────────
    const regA = await register('owner@example.com', 'Olivia', 'Owner');
    expect(regA.status).toBe(200);
    A.token = regA.body.token;
    A.userId = regA.body.user.id;
    A.email = regA.body.user.email;

    const meA = await req('GET', '/api/v1/auth/me', { token: A.token });
    A.familyId = meA.body.family.id;

    // ── Member account (starts in its own family) ──────────────────────────
    const regB = await register('member@example.com', 'Miles', 'Member');
    expect(regB.status).toBe(200);
    B.token = regB.body.token;
    B.userId = regB.body.user.id;
    B.email = regB.body.user.email;
    const meB = await req('GET', '/api/v1/auth/me', { token: B.token });
    B.familyId = meB.body.family.id;

    // ── Owner invites the member, who joins the owner's family ─────────────
    const invite = await req('POST', '/api/v1/families/invitations', {
      token: A.token,
      body: { email: B.email },
    });
    expect(invite.status).toBe(201);
    const inviteToken = invite.body.invitation.token;

    const join = await req('POST', '/api/v1/families/join', {
      token: B.token,
      body: { familyId: A.familyId, token: inviteToken },
    });
    expect(join.status).toBe(200);
    // The join mints a new token routed at the host family.
    B.token = join.body.token;
    B.familyId = join.body.familyId;

    // ── Shared + private content, created by the owner ─────────────────────
    const famList = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: '🛒 Family Groceries', visibility: 'family', defaultView: 'list' },
    });
    created.familyListId = famList.body.list.id;

    const privList = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: '🔒 Secret Plans', visibility: 'private', defaultView: 'list' },
    });
    created.privateListId = privList.body.list.id;

    const famProject = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: { title: '🏠 Family Renovation', visibility: 'family', defaultView: 'board' },
    });
    created.familyProjectId = famProject.body.project.id;
    created.familyProjectColumns = famProject.body.project.columns;

    const privProject = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: { title: '🚀 Private Startup', visibility: 'private', defaultView: 'board' },
    });
    created.privateProjectId = privProject.body.project.id;

    const privTask = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Secret gift idea', listId: created.privateListId },
    });
    created.privateTaskId = privTask.body.task.id;
  });

  // ── 1. Registration, login, namespace isolation ──────────────────────────

  it('registers a new account and rejects a duplicate email', async () => {
    const fresh = await register('newbie@example.com', 'New', 'Bie');
    expect(fresh.status).toBe(200);
    expect(fresh.body.token).toBeTypeOf('string');
    expect(fresh.body.user.email).toBe('newbie@example.com');

    const dup = await register('newbie@example.com', 'New', 'Bie');
    expect(dup.status).toBe(409);
  });

  it('logs in with valid credentials and rejects bad ones', async () => {
    const ok = await req('POST', '/api/v1/auth/login', {
      body: { email: 'owner@example.com', password: 'TestPass123!' },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTypeOf('string');

    const bad = await req('POST', '/api/v1/auth/login', {
      body: { email: 'owner@example.com', password: 'wrong-password' },
    });
    expect(bad.status).toBe(401);
  });

  it('assigns each fresh registration its own family namespace', async () => {
    const reg = await register('isolated@example.com', 'Iso', 'Lated');
    const me = await req('GET', '/api/v1/auth/me', { token: reg.body.token });
    expect(me.body.family.id).not.toBe(A.familyId);
    // A token from one family cannot read another family's workspace.
    const boot = await req('GET', '/api/v1/bootstrap', { token: reg.body.token });
    expect(boot.status).toBe(200);
    expect(boot.body.projects.find((p: any) => p.id === created.familyProjectId)).toBeUndefined();
  });

  it('requires a bearer token for protected routes', async () => {
    const res = await req('GET', '/api/v1/bootstrap');
    expect(res.status).toBe(401);
  });

  // ── 2 & 3. Family vs private, and the privacy invariant ──────────────────

  it('gives the owner both family and private items', async () => {
    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.status).toBe(200);
    const listIds = boot.body.lists.map((l: any) => l.id);
    const projectIds = boot.body.projects.map((p: any) => p.id);
    expect(listIds).toContain(created.familyListId);
    expect(listIds).toContain(created.privateListId);
    expect(projectIds).toContain(created.familyProjectId);
    expect(projectIds).toContain(created.privateProjectId);
  });

  it('shows family items to both members but hides private items from the other member', async () => {
    const boot = await req('GET', '/api/v1/bootstrap', { token: B.token });
    expect(boot.status).toBe(200);

    const listIds = boot.body.lists.map((l: any) => l.id);
    const projectIds = boot.body.projects.map((p: any) => p.id);

    // Family items are shared...
    expect(listIds).toContain(created.familyListId);
    expect(projectIds).toContain(created.familyProjectId);
    // ...private items are not.
    expect(listIds).not.toContain(created.privateListId);
    expect(projectIds).not.toContain(created.privateProjectId);
    expect(boot.body.tasks.find((t: any) => t.id === created.privateTaskId)).toBeUndefined();
  });

  it('lets the other member collaborate on family kanban columns', async () => {
    const boot = await req('GET', '/api/v1/bootstrap', { token: B.token });
    const project = boot.body.projects.find((p: any) => p.id === created.familyProjectId);
    expect(project.columns.map((c: any) => c.title)).toEqual(['To Do', 'In Progress', 'Blocked', 'Done']);

    // The member can add a column to the shared board.
    const column = await req('POST', '/api/v1/columns', {
      token: B.token,
      body: { projectId: created.familyProjectId, title: 'Review' },
    });
    expect(column.status).toBe(201);
  });

  it('hides another member private items from direct access', async () => {
    const patch = await req('PATCH', `/api/v1/lists/${created.privateListId}`, {
      token: B.token,
      body: { title: 'hijacked' },
    });
    expect(patch.status).toBe(404);

    const patchProject = await req('PATCH', `/api/v1/projects/${created.privateProjectId}`, {
      token: B.token,
      body: { title: 'hijacked' },
    });
    expect(patchProject.status).toBe(404);

    const patchTask = await req('PATCH', `/api/v1/tasks/${created.privateTaskId}`, {
      token: B.token,
      body: { title: 'hijacked' },
    });
    expect(patchTask.status).toBe(404);
  });

  // ── 4. Kanban + subtasks ─────────────────────────────────────────────────

  it('moves a task across columns and syncs completion with the Done column', async () => {
    // A standalone list gets default To Do / Doing / Done columns.
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: '🚚 Moving List', visibility: 'family' },
    });
    const listId = list.body.list.id;
    const columns = list.body.list.columns as Array<{ id: number; title: string }>;
    expect(columns.map((c) => c.title)).toEqual(['To Do', 'Doing', 'Done']);

    const task = await req('POST', '/api/v1/tasks', {
      token: B.token,
      body: { title: 'Pack the boxes', listId, columnId: columns.find((c) => c.title === 'To Do')!.id },
    });
    expect(task.status).toBe(201);
    const taskId = task.body.task.id;
    expect(task.body.task.completed).toBe(false);

    // Move to Done → completion is set automatically.
    const moved = await req('PATCH', `/api/v1/tasks/${taskId}`, {
      token: B.token,
      body: { columnId: columns.find((c) => c.title === 'Done')!.id },
    });
    expect(moved.status).toBe(200);
    expect(moved.body.task.completed).toBe(true);
    expect(moved.body.task.columnId).toBe(columns.find((c) => c.title === 'Done')!.id);

    // Move back out of Done → completion is cleared.
    const back = await req('PATCH', `/api/v1/tasks/${taskId}`, {
      token: B.token,
      body: { columnId: columns.find((c) => c.title === 'Doing')!.id },
    });
    expect(back.body.task.completed).toBe(false);
  });

  it('adds, toggles, and counts subtasks', async () => {
    const task = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Trip checklist', listId: created.familyListId },
    });
    const taskId = task.body.task.id;

    const sub1 = await req('POST', `/api/v1/tasks/${taskId}/subtasks`, {
      token: A.token,
      body: { title: 'Passports' },
    });
    expect(sub1.status).toBe(201);
    const sub1Id = sub1.body.subtask.id;

    await req('POST', `/api/v1/tasks/${taskId}/subtasks`, {
      token: A.token,
      body: { title: 'Chargers' },
    });

    const toggled = await req('PATCH', `/api/v1/subtasks/${sub1Id}`, {
      token: A.token,
      body: { completed: true },
    });
    expect(toggled.body.subtask.completed).toBe(true);
    expect(toggled.body.task.subtaskCount).toBe(2);
    expect(toggled.body.task.completedSubtaskCount).toBe(1);

    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const seen = boot.body.tasks.find((t: any) => t.id === taskId);
    expect(seen.subtasks).toHaveLength(2);
    expect(seen.subtaskCount).toBe(2);
    expect(seen.completedSubtaskCount).toBe(1);

    const del = await req('DELETE', `/api/v1/subtasks/${sub1Id}`, { token: A.token });
    expect(del.status).toBe(200);
  });

  it('reports smart-list counts in the bootstrap payload', async () => {
    const starred = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Starred errand', listId: created.familyListId, starred: true, assignedToUserId: A.userId },
    });
    expect(starred.status).toBe(201);

    const inbox = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Inbox capture' },
    });
    expect(inbox.body.task.listId).toBeNull();
    expect(inbox.body.task.projectId).toBeNull();

    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.counts.starred).toBeGreaterThanOrEqual(1);
    expect(boot.body.counts.assignedToMe).toBeGreaterThanOrEqual(1);
    expect(boot.body.counts.inbox).toBeGreaterThanOrEqual(1);
  });
});
