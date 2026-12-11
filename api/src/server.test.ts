// src/server.test.ts
// End-to-end coverage of the workspace API, exercised through app.fetch (no
// real port). The four things this suite exists to protect:
//
//   1. Registration, login, and namespace isolation between families.
//   2. Creating family vs private lists/projects/tasks.
//   3. The privacy invariant: a family member can see and collaborate on
//      `family` items but never another member's `private` items.
//   4. Kanban mechanics: moving a card between columns and toggling subtasks.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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

  it('reorders a board\u2019s columns and rejects a mismatched order', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: '🗂 Pipeline', visibility: 'family' },
    });
    const listId = list.body.list.id;
    const columns = list.body.list.columns as Array<{ id: number; title: string }>;
    expect(columns.map((c) => c.title)).toEqual(['To Do', 'Doing', 'Done']);

    // The other member rearranges the shared board — Done first.
    const reversed = [...columns].reverse().map((c) => c.id);
    const reorder = await req('POST', '/api/v1/columns/reorder', {
      token: B.token,
      body: { listId, order: reversed },
    });
    expect(reorder.status).toBe(200);
    expect(reorder.body.columns.map((c: any) => c.id)).toEqual(reversed);

    // The new order survives a fresh bootstrap read.
    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const fresh = boot.body.lists.find((l: any) => l.id === listId);
    expect(fresh.columns.map((c: any) => c.id)).toEqual(reversed);

    // A partial order — one id missing — is refused rather than trusted.
    const partial = await req('POST', '/api/v1/columns/reorder', {
      token: A.token,
      body: { listId, order: [columns[0].id] },
    });
    expect(partial.status).toBe(400);

    // A column id from another board is refused too.
    const foreign = await req('POST', '/api/v1/columns/reorder', {
      token: A.token,
      body: {
        listId,
        order: [columns[0].id, columns[1].id, created.familyProjectColumns[0].id],
      },
    });
    expect(foreign.status).toBe(400);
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

  // ── Trash: soft delete, restore, retention, purge ─────────────────────────

  it('moves a deleted list to the trash, hides it, and restores it with its tasks', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Trash me', visibility: 'family' },
    });
    expect(list.status).toBe(201);
    const listId = list.body.list.id;

    const task = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Nested task', listId },
    });
    expect(task.status).toBe(201);
    const taskId = task.body.task.id;

    const del = await req('DELETE', `/api/v1/lists/${listId}`, { token: A.token });
    expect(del.status).toBe(200);
    expect(del.body.retentionDays).toBe(7);
    expect(typeof del.body.purgeAt).toBe('string');

    let boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.lists.find((l: any) => l.id === listId)).toBeUndefined();
    expect(boot.body.tasks.find((t: any) => t.id === taskId)).toBeUndefined();
    expect(boot.body.family.trashCount).toBeGreaterThanOrEqual(1);
    expect(boot.body.family.trashRetentionDays).toBe(7);

    const trash = await req('GET', '/api/v1/trash', { token: A.token });
    expect(trash.status).toBe(200);
    expect(trash.body.canManage).toBe(true);
    const listed = trash.body.items.find((i: any) => i.kind === 'list' && i.id === listId);
    expect(listed).toBeTruthy();
    expect(listed.taskCount).toBe(1);
    expect(listed.deletedByName).toBe('Olivia Owner');
    expect(listed.daysRemaining).toBeGreaterThanOrEqual(6);

    const restored = await req('POST', `/api/v1/trash/list/${listId}/restore`, { token: A.token });
    expect(restored.status).toBe(200);

    boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.lists.find((l: any) => l.id === listId)).toBeTruthy();
    expect(boot.body.tasks.find((t: any) => t.id === taskId)).toBeTruthy();
  });

  it('hides the lists and tasks nested under a deleted project until it is restored', async () => {
    const project = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: { title: 'Project in the trash', visibility: 'family' },
    });
    const projectId = project.body.project.id;
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Nested list', visibility: 'family', projectId },
    });
    const listId = list.body.list.id;
    const task = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Nested under project', listId },
    });
    const taskId = task.body.task.id;

    expect((await req('DELETE', `/api/v1/projects/${projectId}`, { token: A.token })).status).toBe(200);

    let boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.projects.find((p: any) => p.id === projectId)).toBeUndefined();
    expect(boot.body.lists.find((l: any) => l.id === listId)).toBeUndefined();
    expect(boot.body.tasks.find((t: any) => t.id === taskId)).toBeUndefined();

    const trash = await req('GET', '/api/v1/trash', { token: A.token });
    const listed = trash.body.items.find((i: any) => i.kind === 'project' && i.id === projectId);
    expect(listed).toBeTruthy();
    expect(listed.taskCount).toBe(1);

    const restored = await req('POST', `/api/v1/trash/project/${projectId}/restore`, {
      token: A.token,
    });
    expect(restored.status).toBe(200);

    boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.projects.find((p: any) => p.id === projectId)).toBeTruthy();
    expect(boot.body.lists.find((l: any) => l.id === listId)).toBeTruthy();
    expect(boot.body.tasks.find((t: any) => t.id === taskId)).toBeTruthy();
  });

  it('lets an owner change the family retention window but not a member', async () => {
    const changed = await req('PATCH', '/api/v1/trash/settings', {
      token: A.token,
      body: { retentionDays: 14 },
    });
    expect(changed.status).toBe(200);
    expect(changed.body.retentionDays).toBe(14);

    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.family.trashRetentionDays).toBe(14);

    const denied = await req('PATCH', '/api/v1/trash/settings', {
      token: B.token,
      body: { retentionDays: 3 },
    });
    expect(denied.status).toBe(403);

    // Put the window back so the purge test below is deterministic.
    await req('PATCH', '/api/v1/trash/settings', { token: A.token, body: { retentionDays: 7 } });
  });

  it('hides an archived list from the workspace and lists it for unarchiving', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Archive me', visibility: 'family' },
    });
    const listId = list.body.list.id;

    const archived = await req('PATCH', `/api/v1/lists/${listId}`, {
      token: A.token,
      body: { archived: true },
    });
    expect(archived.status).toBe(200);
    expect(archived.body.list.archivedAt).toBeTruthy();

    let boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.lists.find((l: any) => l.id === listId)).toBeUndefined();

    let trash = await req('GET', '/api/v1/trash', { token: A.token });
    expect(
      trash.body.archivedItems.find((i: any) => i.kind === 'list' && i.id === listId),
    ).toBeTruthy();

    // Archived items are kept indefinitely, not purged on the delete window.
    const db = getFamilyClient(A.familyId);
    await db.execute({
      sql: 'UPDATE lists SET archived_at = ? WHERE id = ?',
      args: [new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(), listId],
    });
    trash = await req('GET', '/api/v1/trash', { token: A.token });
    expect(
      trash.body.archivedItems.find((i: any) => i.kind === 'list' && i.id === listId),
    ).toBeTruthy();

    const unarchived = await req('PATCH', `/api/v1/lists/${listId}`, {
      token: A.token,
      body: { archived: false },
    });
    expect(unarchived.status).toBe(200);
    boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.lists.find((l: any) => l.id === listId)).toBeTruthy();
  });

  it('purges items whose retention window has elapsed', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Expired item', visibility: 'family' },
    });
    const listId = list.body.list.id;
    expect((await req('DELETE', `/api/v1/lists/${listId}`, { token: A.token })).status).toBe(200);

    const db = getFamilyClient(A.familyId);
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    await db.execute({
      sql: 'UPDATE lists SET deleted_at = ? WHERE id = ?',
      args: [old, listId],
    });

    const trash = await req('GET', '/api/v1/trash', { token: A.token });
    expect(trash.body.items.find((i: any) => i.kind === 'list' && i.id === listId)).toBeUndefined();

    const row = await db.execute({ sql: 'SELECT id FROM lists WHERE id = ?', args: [listId] });
    expect(row.rows).toHaveLength(0);
  });

  it('permanently deletes an item from the trash on request', async () => {
    const project = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: { title: 'Delete forever', visibility: 'family' },
    });
    const projectId = project.body.project.id;
    await req('DELETE', `/api/v1/projects/${projectId}`, { token: A.token });

    const purged = await req('DELETE', `/api/v1/trash/project/${projectId}`, { token: A.token });
    expect(purged.status).toBe(200);

    const trash = await req('GET', '/api/v1/trash', { token: A.token });
    expect(trash.body.items.find((i: any) => i.kind === 'project' && i.id === projectId)).toBeUndefined();
  });

  // ── Activity stream: audit trail of workspace changes ─────────────────────

  it('records workspace changes in the activity stream, newest first', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Audit list', visibility: 'family' },
    });
    const listId = list.body.list.id;
    const task = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Audit task', listId },
    });
    const taskId = task.body.task.id;
    await req('PATCH', `/api/v1/tasks/${taskId}`, { token: A.token, body: { completed: true } });

    const page = await req('GET', '/api/v1/activity?limit=50', { token: A.token });
    expect(page.status).toBe(200);
    const ids = page.body.events.map((e: any) => e.id);
    expect(ids).toEqual([...ids].sort((a: number, b: number) => b - a));

    const created = page.body.events.find(
      (e: any) => e.action === 'task.created' && e.metadata?.title === 'Audit task',
    );
    expect(created).toBeTruthy();
    expect(created.actorName).toBe('Olivia Owner');
    expect(created.summary).toContain('Audit task');
    expect(created.entityType).toBe('task');

    const completed = page.body.events.find(
      (e: any) => e.action === 'task.completed' && e.metadata?.title === 'Audit task',
    );
    expect(completed).toBeTruthy();
  });

  it('keeps a private item’s activity out of a family member’s stream', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Private audit list', visibility: 'private' },
    });
    const listId = list.body.list.id;
    await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Secret audit task', listId },
    });

    const owner = await req('GET', '/api/v1/activity?limit=200', { token: A.token });
    expect(owner.body.events.find((e: any) => e.metadata?.title === 'Secret audit task')).toBeTruthy();

    const member = await req('GET', '/api/v1/activity?limit=200', { token: B.token });
    expect(member.body.events.find((e: any) => e.metadata?.title === 'Secret audit task')).toBeUndefined();
    // The member still sees the family-visible changes.
    expect(member.body.events.length).toBeGreaterThan(0);
  });

  it('retags earlier activity when an item is made private', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Flip list', visibility: 'family' },
    });
    const listId = list.body.list.id;
    const task = await req('POST', '/api/v1/tasks', {
      token: A.token,
      body: { title: 'Flip task', listId },
    });
    const taskId = task.body.task.id;

    let member = await req('GET', '/api/v1/activity?limit=200', { token: B.token });
    expect(member.body.events.find((e: any) => e.metadata?.title === 'Flip task')).toBeTruthy();

    await req('PATCH', `/api/v1/tasks/${taskId}`, {
      token: A.token,
      body: { visibility: 'private' },
    });

    member = await req('GET', '/api/v1/activity?limit=200', { token: B.token });
    expect(member.body.events.find((e: any) => e.metadata?.title === 'Flip task')).toBeUndefined();

    const owner = await req('GET', '/api/v1/activity?limit=200', { token: A.token });
    expect(owner.body.events.find((e: any) => e.metadata?.title === 'Flip task')).toBeTruthy();
  });

  it('filters the activity stream by entity type and actor, and pages with a cursor', async () => {
    const tasksOnly = await req('GET', '/api/v1/activity?entityType=task&limit=200', { token: A.token });
    expect(tasksOnly.body.events.length).toBeGreaterThan(0);
    expect(tasksOnly.body.events.every((e: any) => e.entityType === 'task')).toBe(true);

    const byActor = await req(
      'GET',
      `/api/v1/activity?actor=${encodeURIComponent(A.userId)}&limit=200`,
      { token: A.token },
    );
    expect(byActor.body.events.length).toBeGreaterThan(0);
    expect(byActor.body.events.every((e: any) => e.actorUserId === A.userId)).toBe(true);

    const first = await req('GET', '/api/v1/activity?limit=3', { token: A.token });
    expect(first.body.events).toHaveLength(3);
    expect(first.body.hasMore).toBe(true);
    expect(typeof first.body.nextCursor).toBe('number');

    const second = await req(
      'GET',
      `/api/v1/activity?limit=3&before=${first.body.nextCursor}`,
      { token: A.token },
    );
    expect(second.body.events).toHaveLength(3);
    const firstIds = first.body.events.map((e: any) => e.id);
    const secondIds = second.body.events.map((e: any) => e.id);
    expect(secondIds.some((id: number) => firstIds.includes(id))).toBe(false);
  });

  it('records deletes, restores, purges, and retention changes', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Audit trash', visibility: 'family' },
    });
    const listId = list.body.list.id;
    await req('DELETE', `/api/v1/lists/${listId}`, { token: A.token });
    await req('POST', `/api/v1/trash/list/${listId}/restore`, { token: A.token });

    const project = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: { title: 'Audit purge', visibility: 'family' },
    });
    const projectId = project.body.project.id;
    await req('DELETE', `/api/v1/projects/${projectId}`, { token: A.token });
    await req('DELETE', `/api/v1/trash/project/${projectId}`, { token: A.token });

    const page = await req('GET', '/api/v1/activity?limit=200', { token: A.token });
    const actions = page.body.events.map((e: any) => e.action);
    expect(actions).toContain('list.deleted');
    expect(actions).toContain('list.restored');
    expect(actions).toContain('project.purged');
    expect(actions).toContain('household.trash_retention_changed');

    const purged = page.body.events.find((e: any) => e.action === 'project.purged');
    expect(purged.metadata.title).toBe('Audit purge');
    expect(purged.summary).toContain('Audit purge');
  });
});

// ── Platform admin promotion + the admin settings surface ──────────────────
//
// ADMIN_EMAIL is the switch that designates the platform admin. These tests set
// it after the workspace suite has already registered (and auto-promoted) its
// first user, which is exactly the "set it in .env and it wasn't honoured"
// case: the promotion must take effect on the next register/login without a
// container restart.
describe('Platform admin promotion and settings', () => {
  const ADMIN_EMAIL = 'admin@example.com';
  const admin = {} as Account;
  const regular = {} as Account;
  let priorAdminEmail: string | undefined;

  beforeAll(async () => {
    priorAdminEmail = process.env.ADMIN_EMAIL;
    process.env.ADMIN_EMAIL = ADMIN_EMAIL;

    // The ADMIN_EMAIL account registers second (owner@example.com already
    // exists from the suite above and was the fallback admin) — it must still
    // be promoted at registration.
    const reg = await register(ADMIN_EMAIL, 'Ada', 'Admin');
    expect(reg.status).toBe(200);
    admin.token = reg.body.token;
    admin.userId = reg.body.user.id;
    admin.email = reg.body.user.email;

    const reg2 = await register('regular@example.com', 'Rita', 'Regular');
    expect(reg2.status).toBe(200);
    regular.token = reg2.body.token;
    regular.userId = reg2.body.user.id;
    regular.email = reg2.body.user.email;
  });

  afterAll(() => {
    if (priorAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = priorAdminEmail;
  });

  it('promotes the ADMIN_EMAIL account at registration and reports it on /me', async () => {
    const me = await req('GET', '/api/v1/auth/me', { token: admin.token });
    expect(me.status).toBe(200);
    expect(me.body.user.isPlatformAdmin).toBe(true);
  });

  it('honours ADMIN_EMAIL on login (no restart needed)', async () => {
    const login = await req('POST', '/api/v1/auth/login', {
      body: { email: ADMIN_EMAIL, password: 'TestPass123!' },
    });
    expect(login.status).toBe(200);
    expect(login.body.user.isPlatformAdmin).toBe(true);
  });

  it('exposes isPlatformAdmin=false on the bootstrap payload for a regular account', async () => {
    const boot = await req('GET', '/api/v1/bootstrap', { token: regular.token });
    expect(boot.status).toBe(200);
    expect(boot.body.user.isPlatformAdmin).toBe(false);
  });

  it('serves settings, overview, and registry to the platform admin', async () => {
    const settings = await req('GET', '/api/v1/settings', { token: admin.token });
    expect(settings.status).toBe(200);
    expect(typeof settings.body.settings.signupEnabled).toBe('boolean');
    expect(settings.body.settings.smtpConfigured).toBe(false);

    const overview = await req('GET', '/api/v1/settings/overview', { token: admin.token });
    expect(overview.status).toBe(200);
    expect(overview.body.overview.rollup.accounts).toBeGreaterThan(0);
    expect(overview.body.overview.rollup.platformAdmins).toBe(1);
    expect(Array.isArray(overview.body.overview.components)).toBe(true);
    expect(overview.body.overview.components.map((c: any) => c.key)).toEqual(
      expect.arrayContaining(['registry', 'families', 'mail']),
    );

    const registry = await req('GET', '/api/v1/settings/registry', { token: admin.token });
    expect(registry.status).toBe(200);
    expect(Array.isArray(registry.body.registry.families)).toBe(true);
    expect(Array.isArray(registry.body.registry.users)).toBe(true);
    const adminRow = registry.body.registry.users.find((u: any) => u.email === ADMIN_EMAIL);
    expect(adminRow.isPlatformAdmin).toBe(true);
  });

  it('rejects non-admin access to the admin settings surface with 403', async () => {
    for (const path of ['/api/v1/settings', '/api/v1/settings/overview', '/api/v1/settings/registry']) {
      const res = await req('GET', path, { token: regular.token });
      expect(res.status, path).toBe(403);
    }
  });

  it('persists SMTP settings via PUT and reflects them in GET', async () => {
    const put = await req('PUT', '/api/v1/settings', {
      token: admin.token,
      body: {
        smtpHost: 'smtp.example.com',
        smtpPort: 2525,
        smtpUser: 'mailer@example.com',
        smtpPass: 'sup3r-secret',
        smtpFrom: 'CribList <no-reply@example.com>',
      },
    });
    expect(put.status).toBe(200);

    const settings = await req('GET', '/api/v1/settings', { token: admin.token });
    expect(settings.body.settings.smtpHost).toBe('smtp.example.com');
    expect(settings.body.settings.smtpPort).toBe(2525);
    expect(settings.body.settings.smtpUser).toBe('mailer@example.com');
    expect(settings.body.settings.smtpFrom).toBe('CribList <no-reply@example.com>');
    expect(settings.body.settings.smtpConfigured).toBe(true);

    // The password is never echoed back, only its presence.
    expect(settings.body.settings.smtpPass).toBeUndefined();
  });
});

// ── Family export / restore ─────────────────────────────────────────────────
//
// The bulk data escape hatch: `GET /families/:id/export` and
// `POST /families/:id/restore`. Export is filtered for a non-owner; restore is
// owner/admin only and re-applies the payload's visibility/owner rows verbatim.
describe('Family export and restore', () => {
  let snapshot: any;

  it('lets the owner export everything, including private items', async () => {
    const res = await req('GET', `/api/v1/families/${A.familyId}/export`, { token: A.token });
    expect(res.status).toBe(200);
    expect(res.body.format).toBe('criblist-family-export');
    expect(res.body.version).toBe(1);
    expect(res.body.scope).toBe('full');
    expect(res.body.counts.projects).toBeGreaterThanOrEqual(2);
    expect(res.body.lists.some((l: any) => l.id === created.privateListId)).toBe(true);
    expect(res.body.tasks.some((t: any) => t.id === created.privateTaskId)).toBe(true);
    snapshot = res.body;
  });

  it("scopes a non-owner's export to what they can see", async () => {
    const res = await req('GET', `/api/v1/families/${A.familyId}/export`, { token: B.token });
    expect(res.status).toBe(200);
    expect(res.body.scope).toBe('visible');
    expect(res.body.lists.some((l: any) => l.id === created.familyListId)).toBe(true);
    expect(res.body.lists.some((l: any) => l.id === created.privateListId)).toBe(false);
    expect(res.body.tasks.some((t: any) => t.id === created.privateTaskId)).toBe(false);
  });

  it('rejects a restore from a non-owner member with 403', async () => {
    const res = await req('POST', `/api/v1/families/${A.familyId}/restore`, {
      token: B.token,
      body: snapshot,
    });
    expect(res.status).toBe(403);
  });

  it('rejects a restore aimed at a different family with 404', async () => {
    const res = await req('POST', '/api/v1/families/deadbeefdeadbeef/restore', {
      token: A.token,
      body: snapshot,
    });
    expect(res.status).toBe(404);
  });

  it('round-trips: restore replaces the workspace and keeps visibility', async () => {
    // A change the restore should discard.
    const extra = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Temp list', visibility: 'family' },
    });
    expect(extra.status).toBe(201);
    const extraId = extra.body.list.id;

    const res = await req('POST', `/api/v1/families/${A.familyId}/restore`, {
      token: A.token,
      body: snapshot,
    });
    expect(res.status).toBe(200);
    expect(res.body.restored.tasks).toBe(snapshot.counts.tasks);

    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.lists.find((l: any) => l.id === extraId)).toBeUndefined();
    expect(boot.body.lists.find((l: any) => l.id === created.privateListId)).toBeDefined();
    expect(boot.body.tasks.find((t: any) => t.id === created.privateTaskId)).toBeDefined();

    // Visibility is re-applied: the member still cannot see the owner's private list.
    const bootB = await req('GET', '/api/v1/bootstrap', { token: B.token });
    expect(bootB.body.lists.find((l: any) => l.id === created.privateListId)).toBeUndefined();
    expect(bootB.body.lists.find((l: any) => l.id === created.familyListId)).toBeDefined();
  });
});

// ── Container sort modes ────────────────────────────────────────────────────
//
// The `sort_mode` column (family migration v3), its validation, and the
// visibility rules that must hold around it. Runs on the owner/member accounts
// from the workspace suite.
describe('Container sort modes', () => {
  it('adds a defaulted sort_mode column to lists and projects', async () => {
    const db = getFamilyClient(A.familyId);
    const listCols = (await db.execute({ sql: 'PRAGMA table_info(lists)' })).rows.map(
      (r: any) => String(r.name),
    );
    const projectCols = (await db.execute({ sql: 'PRAGMA table_info(projects)' })).rows.map(
      (r: any) => String(r.name),
    );
    expect(listCols).toContain('sort_mode');
    expect(projectCols).toContain('sort_mode');

    // A pre-existing row defaults to manual.
    const row = (
      await db.execute({ sql: 'SELECT sort_mode FROM lists WHERE id = ?', args: [created.familyListId] })
    ).rows[0] as { sort_mode: string };
    expect(row.sort_mode).toBe('manual');
  });

  it('exposes sortMode on bootstrap containers', async () => {
    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    const list = boot.body.lists.find((l: any) => l.id === created.familyListId);
    const project = boot.body.projects.find((p: any) => p.id === created.familyProjectId);
    expect(list.sortMode).toBe('manual');
    expect(project.sortMode).toBe('manual');
  });

  it('creates and updates a list sort_mode', async () => {
    const created0 = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Sortable Groceries', visibility: 'family', sortMode: 'label' },
    });
    expect(created0.status).toBe(201);
    expect(created0.body.list.sortMode).toBe('label');
    const listId = created0.body.list.id;

    const patched = await req('PATCH', `/api/v1/lists/${listId}`, {
      token: A.token,
      body: { sortMode: 'due' },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.list.sortMode).toBe('due');

    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.lists.find((l: any) => l.id === listId).sortMode).toBe('due');
  });

  it('creates and updates a project sort_mode', async () => {
    const created0 = await req('POST', '/api/v1/projects', {
      token: A.token,
      body: { title: 'Sortable Board', visibility: 'family', sortMode: 'alpha' },
    });
    expect(created0.status).toBe(201);
    expect(created0.body.project.sortMode).toBe('alpha');
    const projectId = created0.body.project.id;

    const patched = await req('PATCH', `/api/v1/projects/${projectId}`, {
      token: A.token,
      body: { sortMode: 'priority' },
    });
    expect(patched.body.project.sortMode).toBe('priority');
  });

  it('rejects an invalid sort_mode with 400', async () => {
    const badCreate = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Bad sort', visibility: 'family', sortMode: 'sideways' },
    });
    expect(badCreate.status).toBe(400);

    const badPatch = await req('PATCH', `/api/v1/lists/${created.familyListId}`, {
      token: A.token,
      body: { sortMode: 'sideways' },
    });
    expect(badPatch.status).toBe(400);
  });

  it('lets the other member set the sort_mode of a shared list', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Shared sort', visibility: 'family' },
    });
    const listId = list.body.list.id;

    const patched = await req('PATCH', `/api/v1/lists/${listId}`, {
      token: B.token,
      body: { sortMode: 'label' },
    });
    expect(patched.status).toBe(200);

    // The owner sees the member's choice — one shared ordering for the household.
    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.lists.find((l: any) => l.id === listId).sortMode).toBe('label');
  });

  it("does not let the other member touch a private list's sort_mode", async () => {
    const patched = await req('PATCH', `/api/v1/lists/${created.privateListId}`, {
      token: B.token,
      body: { sortMode: 'label' },
    });
    expect(patched.status).toBe(404);

    const boot = await req('GET', '/api/v1/bootstrap', { token: B.token });
    expect(boot.body.lists.find((l: any) => l.id === created.privateListId)).toBeUndefined();
  });

  it('round-trips sort_mode through export and restore', async () => {
    const list = await req('POST', '/api/v1/lists', {
      token: A.token,
      body: { title: 'Exported sort', visibility: 'family', sortMode: 'priority' },
    });
    const listId = list.body.list.id;

    const snapshot = await req('GET', `/api/v1/families/${A.familyId}/export`, { token: A.token });
    expect(snapshot.status).toBe(200);
    const exported = snapshot.body.lists.find((l: any) => l.id === listId);
    expect(exported.sortMode).toBe('priority');

    // Restore must carry the sort mode back, not silently reset it to manual.
    const restore = await req('POST', `/api/v1/families/${A.familyId}/restore`, {
      token: A.token,
      body: snapshot.body,
    });
    expect(restore.status).toBe(200);
    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.lists.find((l: any) => l.id === listId).sortMode).toBe('priority');
  });
});
