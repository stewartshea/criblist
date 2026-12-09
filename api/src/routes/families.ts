// routes/families.ts
// Family membership: who is in the family, how someone is invited, and how an
// invitation is accepted (which moves the joiner's account into the host
// family's namespace).
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import { NAMESPACE_HOUSEHOLD_ID } from '../db-core';
import { ensureRegistry, getFamilyClient, removeFamily } from '../namespaces';
import { getAppSettings, sendMail, smtpConfigured, baseUrl } from '../mail';
import { renderFamilyInviteEmail } from '../mail-templates';
import { jwtSecret, type AuthEnv } from '../auth';
import { buildFamilyExport, familyExportSchema, restoreFamily } from '../family-export';
import { recordActivity } from '../activity';

const familyRoutes = new Hono<AuthEnv>();

const inviteSchema = z.object({ email: z.string().email() });
const joinSchema = z.object({
  familyId: z.string().min(1),
  token: z.string().min(1),
});

function isoNow(): string {
  return new Date().toISOString();
}

function generateInviteToken(): string {
  return randomBytes(24).toString('hex');
}

async function familyRole(db: ReturnType<typeof getFamilyClient>, userId: string): Promise<string | null> {
  const res = await db.execute({
    sql: 'SELECT role FROM user_households WHERE user_id = ? AND household_id = ? LIMIT 1',
    args: [userId, NAMESPACE_HOUSEHOLD_ID],
  });
  const row = res.rows[0];
  return row ? String(row.role) : null;
}

function signToken(userId: string, email: string, familyId: string, role: string): string {
  return jwt.sign({ userId, email, familyId, role }, jwtSecret(), { expiresIn: '30d' });
}

// GET / — the family this account belongs to.
familyRoutes.get('/', async (c) => {
  const familyId = c.get('familyId');
  const userId = c.get('userId');
  const db = c.get('db');

  const registry = await ensureRegistry();
  const fam = await registry.execute({
    sql: 'SELECT family_id, name, family_code, status FROM families WHERE family_id = ? LIMIT 1',
    args: [familyId],
  });
  if (fam.rows.length === 0) return c.json({ error: 'Family not found' }, 404);
  const row = fam.rows[0] as any;
  const role = (await familyRole(db, userId)) ?? 'member';
  const count = await db.execute({
    sql: 'SELECT COUNT(*) AS cnt FROM family_members WHERE household_id = ?',
    args: [NAMESPACE_HOUSEHOLD_ID],
  });
  return c.json({
    family: {
      id: row.family_id,
      name: row.name,
      code: row.family_code,
      status: row.status,
      role,
      memberCount: Number((count.rows[0] as any)?.cnt ?? 0),
    },
  });
});

// GET /members — the people in this family.
familyRoutes.get('/members', async (c) => {
  const db = c.get('db');
  const res = await db.execute({
    sql: `SELECT fm.id, fm.name, fm.member_type, fm.email, fm.avatar, fm.color, fm.user_id, fm.created_at,
                 uh.role AS account_role
          FROM family_members fm
          LEFT JOIN user_households uh ON uh.user_id = fm.user_id AND uh.household_id = fm.household_id
          WHERE fm.household_id = ?
          ORDER BY fm.id`,
    args: [NAMESPACE_HOUSEHOLD_ID],
  });
  const members = res.rows.map((r: any) => ({
    id: Number(r.id),
    name: r.name,
    memberType: r.member_type,
    email: r.email ?? null,
    avatar: r.avatar ?? null,
    color: r.color ?? null,
    userId: r.user_id ?? null,
    role: r.account_role ?? (r.user_id ? 'member' : null),
    hasAccount: Boolean(r.user_id),
    createdAt: r.created_at ?? null,
  }));
  return c.json({ members });
});

// POST /invitations — invite someone by email (owner/admin).
familyRoutes.post('/invitations', zValidator('json', inviteSchema), async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const familyId = c.get('familyId');

  const role = await familyRole(db, userId);
  if (role !== 'owner' && role !== 'admin') {
    return c.json({ error: 'Owner or admin required' }, 403);
  }

  const normalized = c.req.valid('json').email.toLowerCase().trim();

  const existing = await db.execute({
    sql: 'SELECT id, token, status FROM family_invitations WHERE family_id = ? AND email = ? LIMIT 1',
    args: [NAMESPACE_HOUSEHOLD_ID, normalized],
  });
  const prior = existing.rows[0] as { id: number; token: string; status: string } | undefined;
  if (prior && String(prior.status) === 'accepted') {
    return c.json({ error: 'This person has already joined your family' }, 409);
  }

  let inviteId: number;
  let token: string;
  if (prior) {
    inviteId = Number(prior.id);
    token = prior.token;
  } else {
    token = generateInviteToken();
    const ins = await db.execute({
      sql: `INSERT INTO family_invitations (family_id, email, inviter_user_id, token, status, created_at)
            VALUES (?, ?, ?, ?, 'pending', ?)`,
      args: [NAMESPACE_HOUSEHOLD_ID, normalized, userId, token, isoNow()],
    });
    inviteId = ins.lastInsertRowid;
  }

  // The link the invitee opens. Always returned, whether or not email is set up,
  // so the inviter can share it directly when SMTP is unavailable.
  const inviteUrl = `${baseUrl()}/join?family=${encodeURIComponent(familyId)}&token=${encodeURIComponent(token)}`;

  // Send the invitation by email when SMTP is configured. A failure never rolls
  // back the pending invitation — the link stays valid so it can be shared.
  let emailSent = false;
  const settings = await getAppSettings();
  if (smtpConfigured(settings)) {
    try {
      const registry = await ensureRegistry();
      const famRes = await registry.execute({
        sql: 'SELECT name FROM families WHERE family_id = ? LIMIT 1',
        args: [familyId],
      });
      const familyName = String(famRes.rows[0]?.name ?? 'the family');
      const inviterRes = await db.execute({
        sql: 'SELECT first_name FROM users WHERE id = ? LIMIT 1',
        args: [userId],
      });
      const inviterName = String(inviterRes.rows[0]?.first_name ?? '');
      await sendMail(settings, normalized, renderFamilyInviteEmail({ inviterName, familyName, url: inviteUrl }));
      emailSent = true;
    } catch (mailErr) {
      c.get('log').error('family invitation email not sent', { event: 'email_family_invite_failed', inviteId, err: mailErr });
    }
  }

  await recordActivity(db, {
    actorUserId: userId,
    action: 'member.invited',
    entityType: 'invitation',
    entityId: inviteId,
    summary: 'sent a family invitation',
    visibility: 'family',
    ownerUserId: userId,
    // The invited address is owner/admin-only elsewhere; keep it out of the
    // family-wide stream rather than widening that boundary.
    metadata: {},
  });

  return c.json(
    {
      message: emailSent
        ? `Invitation sent to ${normalized}`
        : 'Invitation created — share the link with your family member',
      emailSent,
      inviteUrl,
      invitation: { id: inviteId, email: normalized, token, status: 'pending', familyId },
    },
    201,
  );
});

// GET /invitations — pending invitations (owner/admin).
familyRoutes.get('/invitations', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const role = await familyRole(db, userId);
  if (role !== 'owner' && role !== 'admin') return c.json({ error: 'Owner or admin required' }, 403);

  const res = await db.execute({
    sql: 'SELECT id, email, token, status, created_at, accepted_at FROM family_invitations WHERE family_id = ? ORDER BY created_at DESC',
    args: [NAMESPACE_HOUSEHOLD_ID],
  });
  return c.json({
    invitations: res.rows.map((r: any) => ({
      id: Number(r.id),
      email: r.email,
      token: r.token,
      status: r.status,
      createdAt: r.created_at ?? null,
      acceptedAt: r.accepted_at ?? null,
    })),
  });
});

// DELETE /invitations/:inviteId — revoke a pending invitation (owner/admin).
familyRoutes.delete('/invitations/:inviteId{[0-9]+}', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const role = await familyRole(db, userId);
  if (role !== 'owner' && role !== 'admin') return c.json({ error: 'Owner or admin required' }, 403);

  const inviteId = Number(c.req.param('inviteId'));
  await db.execute({ sql: 'DELETE FROM family_invitations WHERE id = ? AND family_id = ?', args: [inviteId, NAMESPACE_HOUSEHOLD_ID] });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'invitation.revoked',
    entityType: 'invitation',
    entityId: inviteId,
    summary: 'revoked a family invitation',
    visibility: 'family',
    ownerUserId: userId,
    metadata: {},
  });
  return c.json({ message: 'Invitation revoked' });
});

// POST /join — accept an invitation and move this account into the inviting family.
familyRoutes.post('/join', zValidator('json', joinSchema), async (c) => {
  const userId = c.get('userId');
  const { familyId, token } = c.req.valid('json');
  const registry = await ensureRegistry();

  // The routing row is the single source of truth for which namespace this
  // account reads, so it is looked up by user rather than the (possibly stale)
  // token claim.
  const routing = await registry.execute({
    sql: 'SELECT family_id, email FROM user_routing WHERE user_id = ? LIMIT 1',
    args: [userId],
  });
  const me = routing.rows[0] as { family_id: string; email: string } | undefined;
  if (!me) return c.json({ error: 'Account is not registered' }, 404);
  const currentFamilyId = String(me.family_id);

  // An invented familyId must be rejected rather than minting a fresh family.
  const targetFamily = await registry.execute({
    sql: 'SELECT family_id FROM families WHERE family_id = ? LIMIT 1',
    args: [familyId],
  });
  if (targetFamily.rows.length === 0) return c.json({ error: 'This invitation is not valid' }, 404);

  const target = getFamilyClient(familyId);
  const invite = await target.execute({
    sql: 'SELECT id, email, status FROM family_invitations WHERE token = ? LIMIT 1',
    args: [token],
  });
  const invitation = invite.rows[0] as { id: number; email: string; status: string } | undefined;
  if (!invitation) return c.json({ error: 'This invitation is not valid' }, 404);
  if (String(invitation.status) !== 'pending') return c.json({ error: 'This invitation has already been used' }, 409);
  if (String(invitation.email).toLowerCase() !== String(me.email).toLowerCase()) {
    return c.json({ error: 'This invitation was sent to a different email address' }, 403);
  }

  const now = isoNow();
  const accept = { message: 'You have joined the family', familyId, user: { id: userId, email: me.email, role: 'member' } };

  // Re-running after a partial failure: routing already points here.
  if (currentFamilyId === familyId) {
    await target.execute({
      sql: "UPDATE family_invitations SET status = 'accepted', accepted_at = ? WHERE id = ?",
      args: [now, Number(invitation.id)],
    });
    return c.json({ ...accept, token: signToken(userId, me.email, familyId, 'member') });
  }

  // Carry the account profile across: user_households.user_id references
  // users(id) in the host namespace, so the row must exist before membership.
  const source = getFamilyClient(currentFamilyId);
  const profile = await source.execute({
    sql: 'SELECT email, password_hash, first_name, last_name, email_verified FROM users WHERE id = ? LIMIT 1',
    args: [userId],
  });
  const row = profile.rows[0] as
    | { email: string; password_hash: string; first_name: string; last_name: string; email_verified: number }
    | undefined;
  if (!row) return c.json({ error: 'Account profile could not be read' }, 500);

  await target.execute({
    sql: `INSERT OR IGNORE INTO users (id, email, password_hash, first_name, last_name, email_verified, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [userId, row.email, row.password_hash, row.first_name, row.last_name, row.email_verified, now, now],
  });
  await target.execute({
    sql: 'INSERT OR IGNORE INTO user_households (user_id, household_id, role) VALUES (?, ?, ?)',
    args: [userId, NAMESPACE_HOUSEHOLD_ID, 'member'],
  });

  const existingMember = await target.execute({
    sql: 'SELECT id FROM family_members WHERE household_id = ? AND user_id = ? LIMIT 1',
    args: [NAMESPACE_HOUSEHOLD_ID, userId],
  });
  let memberId = existingMember.rows[0]?.id ? Number(existingMember.rows[0].id) : null;
  if (!memberId) {
    const insMember = await target.execute({
      sql: `INSERT INTO family_members (household_id, name, member_type, email, user_id, created_at, updated_at)
            VALUES (?, ?, 'adult', ?, ?, ?, ?)`,
      args: [NAMESPACE_HOUSEHOLD_ID, `${row.first_name} ${row.last_name}`.trim() || me.email, me.email, userId, now, now],
    });
    memberId = insMember.lastInsertRowid;
  }

  // Commit point. Everything above is idempotent.
  await registry.execute({
    sql: "UPDATE user_routing SET family_id = ?, role = 'member', updated_at = ? WHERE user_id = ?",
    args: [familyId, now, userId],
  });

  // Detach from the old namespace rather than deleting its data outright, then
  // remove it entirely if this account was its only member.
  const remaining = await source.execute({
    sql: 'SELECT COUNT(*) AS cnt FROM user_households WHERE household_id = ? AND user_id != ?',
    args: [NAMESPACE_HOUSEHOLD_ID, userId],
  });
  await source.execute({
    sql: 'DELETE FROM user_households WHERE user_id = ? AND household_id = ?',
    args: [userId, NAMESPACE_HOUSEHOLD_ID],
  });
  if (Number((remaining.rows[0] as any)?.cnt ?? 0) === 0 && currentFamilyId !== familyId) {
    await removeFamily(currentFamilyId).catch((err) => {
      c.get('log').warn('could not remove vacated family', { familyId: currentFamilyId, err });
    });
  }

  await target.execute({
    sql: "UPDATE family_invitations SET status = 'accepted', accepted_at = ? WHERE id = ?",
    args: [now, Number(invitation.id)],
  });

  await recordActivity(target, {
    actorUserId: userId,
    actorName: `${row.first_name} ${row.last_name}`.trim() || me.email,
    action: 'member.joined',
    entityType: 'member',
    entityId: memberId ?? userId,
    summary: 'joined the family',
    visibility: 'family',
    ownerUserId: userId,
    metadata: { email: me.email },
  });

  return c.json({ ...accept, token: signToken(userId, me.email, familyId, 'member') });
});

// ---------------------------------------------------------------------------
// Bulk data escape hatch — export / restore one family as JSON.
//
// The route is the authorization boundary: `requireAuth` has already bound the
// request to the JWT's family namespace, and `:id` must match that family, so a
// caller can never reach another family's data by editing the path.
// ---------------------------------------------------------------------------

// GET /:id/export — the family's workspace as JSON. Any member may export, but
// only an owner/admin gets other members' private rows: everyone else is scoped
// to `visibility = 'family' OR owner_user_id = <userId>`.
familyRoutes.get('/:id/export', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const familyId = c.get('familyId');
  if (c.req.param('id') !== familyId) return c.json({ error: 'Family not found' }, 404);

  const role = await familyRole(db, userId);
  const includePrivate = role === 'owner' || role === 'admin';

  const registry = await ensureRegistry();
  const fam = await registry.execute({
    sql: 'SELECT name FROM families WHERE family_id = ? LIMIT 1',
    args: [familyId],
  });
  const familyName = (fam.rows[0]?.name as string | undefined) ?? null;

  const payload = await buildFamilyExport(db, {
    familyId,
    userId,
    includePrivate,
    familyName,
  });

  const stamp = new Date().toISOString().slice(0, 10);
  c.header('Content-Disposition', `attachment; filename="criblist-${familyId}-${stamp}.json"`);
  c.get('log').info('family exported', {
    event: 'family_export',
    scope: payload.scope,
    tasks: payload.counts.tasks,
  });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'family.exported',
    entityType: 'family',
    entityId: familyId,
    summary: 'exported the family workspace',
    visibility: 'family',
    ownerUserId: userId,
    metadata: { scope: payload.scope, counts: payload.counts },
  });
  return c.json(payload);
});

// POST /:id/restore — replace the family's workspace from a JSON export. Owner
// or admin only: a restore re-applies the payload's `visibility`/`owner_user_id`
// rows, so it can both widen and remove what a caller can see.
familyRoutes.post('/:id/restore', zValidator('json', familyExportSchema), async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const familyId = c.get('familyId');
  if (c.req.param('id') !== familyId) return c.json({ error: 'Family not found' }, 404);

  const role = await familyRole(db, userId);
  if (role !== 'owner' && role !== 'admin') {
    return c.json({ error: 'Owner or admin required' }, 403);
  }

  const payload = c.req.valid('json');
  const restored = await restoreFamily(db, payload, { userId });
  c.get('log').info('family restored from JSON', { event: 'family_restore', ...restored });
  await recordActivity(db, {
    actorUserId: userId,
    action: 'family.restored',
    entityType: 'family',
    entityId: familyId,
    summary: 'restored the family workspace from a backup',
    visibility: 'family',
    ownerUserId: userId,
    metadata: { counts: restored },
  });
  return c.json({ message: 'Family restored', restored });
});

export { familyRoutes };
