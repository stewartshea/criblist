// routes/auth.ts
// Registration, login, email verification, password reset, and the current-user
// endpoint. Registration provisions a fresh family namespace, creates the
// owner's account + member profile, and seeds a starter workspace so the first
// sign-in is not an empty screen.
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes, randomUUID } from 'node:crypto';
import { NAMESPACE_HOUSEHOLD_ID } from '../db-core';
import { ensureRegistry, getFamilyClient, provisionFamily, removeFamily } from '../namespaces';
import { seedStarterWorkspace } from '../starter-content';
import { getAppSettings, sendMail, baseUrl, effectiveSignup } from '../mail';
import { renderVerifyEmail, renderPasswordResetEmail } from '../mail-templates';
import { ensurePlatformAdmin, isPlatformAdmin } from '../authz';
import { jwtSecret, type AuthEnv } from '../auth';

const authRoutes = new Hono<AuthEnv>();

function newToken(): string {
  return randomBytes(32).toString('hex');
}

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  next: z.string().max(512).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

const forgotSchema = z.object({ email: z.string().email() });
const resetSchema = z.object({ token: z.string().min(10), password: z.string().min(6) });

type RouteRow = { family_id: string; user_id: string; role: string };
type FamilyUserRow = {
  id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  email_verified: number;
};

// POST /register
authRoutes.post('/register', zValidator('json', registerSchema), async (c) => {
  try {
    const { email, password, firstName, lastName, next } = c.req.valid('json');
    const normalized = email.toLowerCase().trim();

    // Instance-level signup switch (env override, else DB setting).
    const settings = await getAppSettings();
    if (!effectiveSignup(settings).enabled) {
      return c.json({ error: 'New account signup is currently disabled by the administrator' }, 403);
    }

    // The registry is the single source of truth for account existence.
    const registry = await ensureRegistry();
    const existing = await registry.execute({
      sql: 'SELECT id FROM user_routing WHERE email = ? LIMIT 1',
      args: [normalized],
    });
    if (existing.rows.length > 0) {
      return c.json({ error: 'User already exists' }, 409);
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const familyId = randomUUID();
    const userId = randomUUID();
    const now = new Date().toISOString();

    const verificationNeeded = Number(settings.email_verification ?? 0) === 1;
    const verificationToken = verificationNeeded ? newToken() : null;
    const verificationExpires = verificationNeeded ? new Date(Date.now() + 24 * 3600 * 1000).toISOString() : null;

    // Create the namespace first; any later failure rolls the whole thing back
    // so a family never exists without its routed owner.
    try {
      const familyDb = await provisionFamily(familyId, `${lastName} Family`);
      await familyDb.execute({
        sql: `INSERT INTO users (id, email, password_hash, first_name, last_name, email_verified, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [userId, normalized, passwordHash, firstName, lastName, verificationNeeded ? 0 : 1, now, now],
      });
      await familyDb.execute({
        sql: 'INSERT INTO user_households (user_id, household_id, role) VALUES (?, ?, ?)',
        args: [userId, NAMESPACE_HOUSEHOLD_ID, 'owner'],
      });
      // The owner is also a family member profile, so they can be assigned tasks.
      await familyDb.execute({
        sql: `INSERT INTO family_members (household_id, name, member_type, email, user_id, created_at, updated_at)
              VALUES (?, ?, 'adult', ?, ?, ?, ?)`,
        args: [NAMESPACE_HOUSEHOLD_ID, `${firstName} ${lastName}`.trim(), normalized, userId, now, now],
      });
      await seedStarterWorkspace(familyDb, userId);

      await registry.execute({
        sql: `INSERT INTO user_routing (id, email, family_id, user_id, role, is_platform_admin, verification_token, verification_expires, last_login_at, created_at, updated_at)
              VALUES (?, ?, ?, ?, 'owner', 0, ?, ?, ?, ?, ?)`,
        // Signing up is activity: stamp last_login_at at register so a brand-new
        // family is never counted as inactive from its created_at alone.
        args: [randomUUID(), normalized, familyId, userId, verificationToken, verificationExpires, now, now, now],
      });
    } catch (err) {
      await removeFamily(familyId).catch(() => {});
      throw err;
    }

    // If ADMIN_EMAIL names this address (or this is the first account and no
    // admin exists yet), promote it now rather than waiting for the next boot.
    await ensurePlatformAdmin();
    const admin = await isPlatformAdmin(userId);

    if (verificationNeeded) {
      const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : null;
      const verifyUrl = `${baseUrl()}/login?verify=${verificationToken}${safeNext ? `&next=${encodeURIComponent(safeNext)}` : ''}`;
      try {
        await sendMail(settings, normalized, renderVerifyEmail({ firstName, url: verifyUrl }));
      } catch (mailErr) {
        // SMTP may be misconfigured; do not block registration, but surface the state.
        c.get('log').error('verification email not sent', { event: 'email_verification_failed', err: mailErr });
      }
      return c.json({
        message: 'User registered — check your email to verify your account',
        requiresEmailVerification: true,
        user: { id: userId, email: normalized, firstName, lastName, emailVerified: false, isPlatformAdmin: admin },
      });
    }

    const token = jwt.sign({ userId, email: normalized, familyId, role: 'owner' }, jwtSecret(), {
      expiresIn: '30d',
    });

    return c.json({
      message: 'User registered successfully',
      token,
      user: { id: userId, email: normalized, firstName, lastName, emailVerified: true, isPlatformAdmin: admin },
    });
  } catch (error) {
    c.get('log').error('registration failed', { err: error });
    return c.json({ error: 'Registration failed' }, 500);
  }
});

// GET /verify-email?token=… — confirm ownership of the account's email.
authRoutes.get('/verify-email', async (c) => {
  const token = c.req.query('token') || '';
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: 'SELECT family_id, user_id FROM user_routing WHERE verification_token = ? AND verification_expires > ? LIMIT 1',
    args: [token, new Date().toISOString()],
  });
  const row = res.rows[0] as RouteRow | undefined;
  if (!row) return c.json({ message: 'Invalid or expired verification link' }, 400);

  const familyDb = getFamilyClient(row.family_id);
  await familyDb.execute({
    sql: 'UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?',
    args: [new Date().toISOString(), row.user_id],
  });
  await registry.execute({
    sql: 'UPDATE user_routing SET verification_token = NULL, verification_expires = NULL, updated_at = ? WHERE user_id = ?',
    args: [new Date().toISOString(), row.user_id],
  });
  return c.json({ message: 'Email verified — you can now sign in' });
});

// POST /forgot-password — email a reset link (never reveals whether the account exists).
authRoutes.post('/forgot-password', zValidator('json', forgotSchema), async (c) => {
  const { email } = c.req.valid('json');
  const normalized = email.toLowerCase().trim();
  const settings = await getAppSettings();
  const registry = await ensureRegistry();

  const userRes = await registry.execute({
    sql: 'SELECT family_id, user_id FROM user_routing WHERE email = ? LIMIT 1',
    args: [normalized],
  });
  const row = userRes.rows[0] as RouteRow | undefined;
  if (!row) {
    // Do not reveal whether the account exists; same response either way.
    return c.json({ message: 'If that email exists, a reset link has been sent' });
  }

  const familyDb = getFamilyClient(row.family_id);
  const nameRes = await familyDb.execute({
    sql: 'SELECT first_name FROM users WHERE id = ? LIMIT 1',
    args: [row.user_id],
  });
  const firstName = String(nameRes.rows[0]?.first_name ?? 'there');

  const token = newToken();
  await registry.execute({
    sql: 'UPDATE user_routing SET reset_token = ?, reset_expires = ? WHERE user_id = ?',
    args: [token, new Date(Date.now() + 3600 * 1000).toISOString(), row.user_id],
  });

  // The token is persisted before sendMail; a broken SMTP config yields a 500
  // but the link stays valid so operators can still complete the reset.
  try {
    await sendMail(settings, normalized, renderPasswordResetEmail({ firstName, url: `${baseUrl()}/login?reset=${token}` }));
  } catch (mailErr) {
    c.get('log').error('password reset email not sent', { event: 'email_password_reset_failed', err: mailErr });
    return c.json({ error: 'SMTP is not configured — reset emails cannot be sent' }, 500);
  }
  return c.json({ message: 'If that email exists, a reset link has been sent' });
});

// POST /reset-password — consume a reset token and set a new password.
authRoutes.post('/reset-password', zValidator('json', resetSchema), async (c) => {
  const { token, password } = c.req.valid('json');
  const registry = await ensureRegistry();
  const res = await registry.execute({
    sql: 'SELECT family_id, user_id FROM user_routing WHERE reset_token = ? AND reset_expires > ? LIMIT 1',
    args: [token, new Date().toISOString()],
  });
  const row = res.rows[0] as RouteRow | undefined;
  if (!row) return c.json({ error: 'Invalid or expired reset token' }, 400);

  const hashedPassword = await bcrypt.hash(password, 10);
  const familyDb = getFamilyClient(row.family_id);
  await familyDb.execute({
    sql: 'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?',
    args: [hashedPassword, new Date().toISOString(), row.user_id],
  });
  await registry.execute({
    sql: 'UPDATE user_routing SET reset_token = NULL, reset_expires = NULL, updated_at = ? WHERE user_id = ?',
    args: [new Date().toISOString(), row.user_id],
  });
  return c.json({ message: 'Password updated — you can now sign in' });
});

// POST /login
authRoutes.post('/login', zValidator('json', loginSchema), async (c) => {
  try {
    const { email, password } = c.req.valid('json');
    const normalized = email.toLowerCase().trim();

    // Route first: which family namespace owns this email?
    const registry = await ensureRegistry();
    const routeResult = await registry.execute({
      sql: 'SELECT family_id, user_id, role FROM user_routing WHERE email = ? LIMIT 1',
      args: [normalized],
    });
    const route = routeResult.rows[0] as RouteRow | undefined;
    if (!route) return c.json({ error: 'Invalid credentials' }, 401);

    const userResult = await getFamilyClient(route.family_id).execute({
      sql: 'SELECT id, email, password_hash, first_name, last_name, email_verified FROM users WHERE id = ? LIMIT 1',
      args: [route.user_id],
    });
    const user = userResult.rows[0] as FamilyUserRow | undefined;
    if (!user) return c.json({ error: 'Invalid credentials' }, 401);

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return c.json({ error: 'Invalid credentials' }, 401);

    await registry.execute({
      sql: 'UPDATE user_routing SET last_login_at = ?, updated_at = ? WHERE user_id = ?',
      args: [new Date().toISOString(), new Date().toISOString(), route.user_id],
    });

    // Promotion on sign-in: an admin whose ADMIN_EMAIL was set in .env after
    // they registered is honoured on the next login, without a restart.
    await ensurePlatformAdmin();
    const admin = await isPlatformAdmin(user.id);

    const token = jwt.sign(
      { userId: user.id, email: user.email, familyId: route.family_id, role: route.role },
      jwtSecret(),
      { expiresIn: '30d' },
    );

    return c.json({
      message: 'Login successful',
      token,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        emailVerified: Number(user.email_verified) === 1,
        isPlatformAdmin: admin,
      },
    });
  } catch (error) {
    c.get('log').error('login failed', { err: error });
    return c.json({ error: 'Login failed' }, 500);
  }
});

// GET /me — the authenticated account and its routed family.
authRoutes.get('/me', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const familyId = c.get('familyId');

  const userRes = await db.execute({
    sql: 'SELECT id, email, first_name, last_name, created_at FROM users WHERE id = ? LIMIT 1',
    args: [userId],
  });
  const user = userRes.rows[0] as any;
  if (!user) return c.json({ error: 'Account not found' }, 404);

  const registry = await ensureRegistry();
  const famRes = await registry.execute({
    sql: `SELECT f.family_id, f.name, f.family_code, r.role
          FROM families f JOIN user_routing r ON r.family_id = f.family_id
          WHERE r.user_id = ? LIMIT 1`,
    args: [userId],
  });
  const fam = famRes.rows[0] as any;
  const admin = await isPlatformAdmin(userId);

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      createdAt: user.created_at,
      isPlatformAdmin: admin,
    },
    family: fam ? { id: fam.family_id, name: fam.name, code: fam.family_code, role: fam.role } : { id: familyId, role: 'member' },
  });
});

export { authRoutes };
