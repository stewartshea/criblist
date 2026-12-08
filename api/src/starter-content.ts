// starter-content.ts
// The workspace a brand-new account wakes up to. Registration calls
// seedStarterWorkspace() so a first sign-in immediately shows the three shapes
// Criblist supports: a shared family list, a private list, and kanban
// projects. It is also safe to call on its own (the seed script does).
//
// Idempotent by inspection: it only writes when the family has no projects and
// no lists yet, so re-running never duplicates the starter set.
import type { SqliteFacade } from './db-core';
import { createList, createProject, createTask, DEFAULT_LIST_COLUMNS } from './workspace-core';

const DAY_MS = 24 * 60 * 60 * 1000;

function inDays(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
}

export async function seedStarterWorkspace(db: SqliteFacade, userId: string): Promise<void> {
  const existing = await db.execute({
    sql: `SELECT
            (SELECT COUNT(*) FROM lists) AS lists,
            (SELECT COUNT(*) FROM projects) AS projects`,
    args: [],
  });
  const row = existing.rows[0] as { lists: number; projects: number } | undefined;
  if (row && (Number(row.lists) > 0 || Number(row.projects) > 0)) {
    return;
  }

  // ── A shared family list ────────────────────────────────────────────────
  const groceriesId = await createList(db, {
    title: 'Groceries',
    icon: 'shopping-cart',
    color: '#22c55e',
    visibility: 'family',
    defaultView: 'list',
    ownerUserId: userId,
    position: 0,
  });
  await createTask(db, { title: 'Milk & eggs', listId: groceriesId, ownerUserId: userId, visibility: 'family' });
  await createTask(db, { title: 'Coffee beans', listId: groceriesId, ownerUserId: userId, visibility: 'family', priority: 'high' });

  // ── A private, personal list ────────────────────────────────────────────
  const personalListId = await createList(db, {
    title: 'Private To-Do',
    icon: 'lock',
    color: '#6366f1',
    visibility: 'private',
    defaultView: 'list',
    ownerUserId: userId,
    position: 1,
  });
  await createTask(db, {
    title: 'This list is private — only you can see it',
    listId: personalListId,
    ownerUserId: userId,
    visibility: 'private',
    notes: 'Lists and cards have a visibility of private or family. Switch it any time.',
  });

  // ── A shared family kanban project ──────────────────────────────────────
  const homeProjectId = await createProject(db, {
    title: 'Home Projects',
    description: 'Shared household projects, tracked on a board.',
    icon: 'home',
    color: '#f59e0b',
    visibility: 'family',
    defaultView: 'board',
    ownerUserId: userId,
    position: 0,
  });
  const homeColumns = await db.execute({
    sql: 'SELECT id, title FROM board_columns WHERE project_id = ? ORDER BY position',
    args: [homeProjectId],
  });
  const todoColumn = homeColumns.rows.find((c) => String(c.title) === 'To Do');
  await createTask(db, {
    title: 'Try dragging a card between columns',
    projectId: homeProjectId,
    columnId: todoColumn ? Number(todoColumn.id) : null,
    ownerUserId: userId,
    visibility: 'family',
    dueDate: inDays(7),
  });

  // ── A private kanban project ────────────────────────────────────────────
  const personalProjectId = await createProject(db, {
    title: 'Personal Projects',
    description: 'Your own boards — invisible to the rest of the family.',
    icon: 'rocket',
    color: '#8b5cf6',
    visibility: 'private',
    defaultView: 'board',
    ownerUserId: userId,
    position: 1,
  });
  const personalColumns = await db.execute({
    sql: 'SELECT id, title FROM board_columns WHERE project_id = ? ORDER BY position',
    args: [personalProjectId],
  });
  const personalTodo = personalColumns.rows.find((c) => String(c.title) === 'To Do');
  await createTask(db, {
    title: 'A private project: family members cannot see this board',
    projectId: personalProjectId,
    columnId: personalTodo ? Number(personalTodo.id) : null,
    ownerUserId: userId,
    visibility: 'private',
  });
}

export { DEFAULT_LIST_COLUMNS };
