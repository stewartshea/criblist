// src/scripts/seed-test-data.ts
//
// Seeds a realistic test family for development, previews, and CI.
//
// Lives under src/ rather than scripts/ so `tsc` compiles it into dist/ with
// the rest of the server. Idempotent: if the test account already exists it
// leaves the database untouched, so it is safe to run on every boot.
//
// Accounts:
//   test@example.com     / TestPass123!   (owner, "Test User")
//   partner@example.com  / TestPass123!   (member, "Alex Rivera")
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { ensureRegistry, getFamilyClient, provisionFamily } from '../namespaces';
import { NAMESPACE_HOUSEHOLD_ID } from '../db-core';
import type { SqliteFacade } from '../db-core';
import { createList, createProject, createSubtask, createTask, isoNow } from '../workspace-core';

export const TEST_FAMILY_ID = '00000000-0000-4000-8000-000000000001';
export const TEST_EMAIL = 'test@example.com';
export const TEST_PASSWORD = 'TestPass123!';
export const PARTNER_EMAIL = 'partner@example.com';
export const PARTNER_NAME = 'Alex Rivera';

const DAY_MS = 24 * 60 * 60 * 1000;

function inDays(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
}

async function columnId(db: SqliteFacade, projectId: number, title: string): Promise<number | null> {
  const res = await db.execute({
    sql: 'SELECT id FROM board_columns WHERE project_id = ? AND title = ? ORDER BY position LIMIT 1',
    args: [projectId, title],
  });
  return res.rows[0] ? Number(res.rows[0].id) : null;
}

async function seedTestData() {
  console.log('Seeding Criblist test data...');

  const registry = await ensureRegistry();

  const already = await registry.execute({
    sql: 'SELECT user_id FROM user_routing WHERE email = ? LIMIT 1',
    args: [TEST_EMAIL],
  });
  if (already.rows.length > 0) {
    console.log(`Test data already present (${TEST_EMAIL}) — nothing to seed.`);
    return;
  }

  const now = isoNow();
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);

  await provisionFamily(TEST_FAMILY_ID, 'Test Family');
  const db = getFamilyClient(TEST_FAMILY_ID);

  // ── Accounts + family member profiles ───────────────────────────────────
  const ownerId = randomUUID();
  const partnerId = randomUUID();

  await db.execute({
    sql: `INSERT INTO users (id, email, password_hash, first_name, last_name, email_verified, created_at, updated_at)
          VALUES (?, ?, ?, 'Test', 'User', 1, ?, ?)`,
    args: [ownerId, TEST_EMAIL, passwordHash, now, now],
  });
  await db.execute({
    sql: `INSERT INTO users (id, email, password_hash, first_name, last_name, email_verified, created_at, updated_at)
          VALUES (?, ?, ?, 'Alex', 'Rivera', 1, ?, ?)`,
    args: [partnerId, PARTNER_EMAIL, passwordHash, now, now],
  });
  await db.execute({
    sql: 'INSERT INTO user_households (user_id, household_id, role) VALUES (?, ?, ?)',
    args: [ownerId, NAMESPACE_HOUSEHOLD_ID, 'owner'],
  });
  await db.execute({
    sql: 'INSERT INTO user_households (user_id, household_id, role) VALUES (?, ?, ?)',
    args: [partnerId, NAMESPACE_HOUSEHOLD_ID, 'member'],
  });
  await db.execute({
    sql: `INSERT INTO family_members (household_id, name, member_type, email, user_id, color, created_at, updated_at)
          VALUES (?, 'Test User', 'adult', ?, ?, '#0ea5e9', ?, ?)`,
    args: [NAMESPACE_HOUSEHOLD_ID, TEST_EMAIL, ownerId, now, now],
  });
  await db.execute({
    sql: `INSERT INTO family_members (household_id, name, member_type, email, user_id, color, created_at, updated_at)
          VALUES (?, ?, 'adult', ?, ?, '#f472b6', ?, ?)`,
    args: [NAMESPACE_HOUSEHOLD_ID, PARTNER_NAME, PARTNER_EMAIL, partnerId, now, now],
  });

  // ── Registry routing (both accounts, one family) ────────────────────────
  await registry.execute({
    sql: `INSERT INTO user_routing (id, email, family_id, user_id, role, is_platform_admin, last_login_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'owner', 1, ?, ?, ?)`,
    args: [randomUUID(), TEST_EMAIL, TEST_FAMILY_ID, ownerId, now, now, now],
  });
  await registry.execute({
    sql: `INSERT INTO user_routing (id, email, family_id, user_id, role, is_platform_admin, last_login_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'member', 0, ?, ?, ?)`,
    args: [randomUUID(), PARTNER_EMAIL, TEST_FAMILY_ID, partnerId, now, now, now],
  });

  // ── Family shared list: Groceries & Costco ──────────────────────────────
  const groceries = await createList(db, {
    title: 'Groceries & Costco',
    icon: 'shopping-cart',
    color: '#22c55e',
    visibility: 'family',
    defaultView: 'list',
    ownerUserId: ownerId,
    position: 0,
  });
  await createTask(db, { title: 'Milk (2 gallons)', listId: groceries, ownerUserId: ownerId, visibility: 'family', assignedToUserId: partnerId, position: 0 });
  await createTask(db, { title: 'Eggs (18 count)', listId: groceries, ownerUserId: ownerId, visibility: 'family', position: 1 });
  await createTask(db, { title: 'Coffee beans — French roast', listId: groceries, ownerUserId: ownerId, visibility: 'family', priority: 'high', position: 2 });
  await createTask(db, { title: 'Dish soap + sponges', listId: groceries, ownerUserId: ownerId, visibility: 'family', position: 3 });
  const costco = await createTask(db, {
    title: 'Costco run (paper towels, snacks)',
    listId: groceries,
    ownerUserId: ownerId,
    visibility: 'family',
    assignedToUserId: ownerId,
    dueDate: inDays(3),
    labels: ['errands'],
    position: 4,
  });
  await createSubtask(db, costco, 'Paper towels');
  await createSubtask(db, costco, 'Trail mix');
  await createSubtask(db, costco, 'Laundry detergent');

  // ── Family shared list: Seasonal Yard & Exterior ────────────────────────
  const yard = await createList(db, {
    title: 'Seasonal Yard & Exterior',
    icon: 'sprout',
    color: '#f59e0b',
    visibility: 'family',
    defaultView: 'list',
    ownerUserId: partnerId,
    position: 1,
  });
  const gutters = await createTask(db, {
    title: 'Clean the gutters',
    listId: yard,
    ownerUserId: partnerId,
    visibility: 'family',
    assignedToUserId: partnerId,
    dueDate: inDays(10),
    notes: 'Before the rainy season starts.',
    labels: ['fall'],
    position: 0,
  });
  await createSubtask(db, gutters, 'Rent the tall ladder');
  await createSubtask(db, gutters, 'Flush downspouts');
  await createTask(db, { title: 'Aerate & overseed the lawn', listId: yard, ownerUserId: partnerId, visibility: 'family', dueDate: inDays(14), position: 1 });
  await createTask(db, { title: 'Winterize the sprinklers', listId: yard, ownerUserId: partnerId, visibility: 'family', dueDate: inDays(30), priority: 'high', position: 2 });

  // ── Family shared kanban project: Nursery & Guest Room Remodel ──────────
  const remodel = await createProject(db, {
    title: 'Nursery & Guest Room Remodel',
    description: 'Turn the spare room into a nursery that still sleeps guests.',
    icon: 'hammer',
    color: '#8b5cf6',
    visibility: 'family',
    defaultView: 'board',
    ownerUserId: ownerId,
    position: 0,
    columns: ['Ideas & Backlog', 'To Buy', 'In Progress', 'Done'],
  });
  const ideas = await columnId(db, remodel, 'Ideas & Backlog');
  const toBuy = await columnId(db, remodel, 'To Buy');
  const inProgress = await columnId(db, remodel, 'In Progress');
  const done = await columnId(db, remodel, 'Done');

  const paint = await createTask(db, {
    title: 'Paint the walls a warm neutral',
    projectId: remodel,
    columnId: inProgress,
    ownerUserId: ownerId,
    visibility: 'family',
    assignedToUserId: ownerId,
    notes: 'Test a few swatches by the window before committing.',
    labels: ['painting', 'design'],
    dueDate: inDays(5),
    position: 0,
  });
  await createSubtask(db, paint, 'Patch nail holes');
  await createSubtask(db, paint, 'Prime the walls');
  await createSubtask(db, paint, 'Two coats of paint');

  await createTask(db, {
    title: 'Order a crib mattress',
    projectId: remodel,
    columnId: toBuy,
    ownerUserId: partnerId,
    visibility: 'family',
    assignedToUserId: partnerId,
    labels: ['purchase'],
    dueDate: inDays(7),
    position: 0,
  });
  await createTask(db, {
    title: 'Measure for blackout curtains',
    projectId: remodel,
    columnId: ideas,
    ownerUserId: ownerId,
    visibility: 'family',
    labels: ['design'],
    position: 0,
  });
  await createTask(db, {
    title: 'Assemble the guest daybed',
    projectId: remodel,
    columnId: done,
    ownerUserId: ownerId,
    visibility: 'family',
    completed: true,
    labels: ['furniture'],
    position: 0,
  });

  // ── Private list (invisible to Alex): Partner Birthday & Holiday Gifts ──
  const gifts = await createList(db, {
    title: 'Partner Birthday & Holiday Gifts',
    icon: 'gift',
    color: '#ec4899',
    visibility: 'private',
    defaultView: 'list',
    ownerUserId: ownerId,
    position: 0,
  });
  await createTask(db, { title: 'Book the weekend cabin', listId: gifts, ownerUserId: ownerId, visibility: 'private', priority: 'high', dueDate: inDays(21) });
  await createTask(db, { title: 'Order the engraved watch', listId: gifts, ownerUserId: ownerId, visibility: 'private', notes: 'Do not tell Alex!' });

  // ── Private kanban project: Personal Side Projects ──────────────────────
  const sideProjects = await createProject(db, {
    title: 'Personal Side Projects',
    description: 'Just for me — a private board the family cannot see.',
    icon: 'rocket',
    color: '#0ea5e9',
    visibility: 'private',
    defaultView: 'board',
    ownerUserId: ownerId,
    position: 0,
    columns: ['Backlog', 'Doing', 'Done'],
  });
  const backlog = await columnId(db, sideProjects, 'Backlog');
  const doing = await columnId(db, sideProjects, 'Doing');
  await createTask(db, { title: 'Sketch the app landing page', projectId: sideProjects, columnId: doing, ownerUserId: ownerId, visibility: 'private', labels: ['design'], position: 0 });
  await createTask(db, { title: 'Read "Shape Up"', projectId: sideProjects, columnId: backlog, ownerUserId: ownerId, visibility: 'private', labels: ['reading'], position: 0 });

  console.log('Seed complete.');
  console.log(`   Owner:   ${TEST_EMAIL}  (password: ${TEST_PASSWORD})`);
  console.log(`   Partner: ${PARTNER_EMAIL} (password: ${TEST_PASSWORD})`);
}

seedTestData()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exit(1);
  });
