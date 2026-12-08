// routes/auth.ts
// Registration, login, and the current-user endpoint. Registration provisions
// a fresh family namespace, creates the owner's account + member profile, and
// seeds a starter workspace so the first sign-in is not an empty screen.
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { NAMESPACE_HOUSEHOLD_ID } from '../db-core';
import { ensureRegistry, getFamilyClient, provisionFamily, removeFamily } from '../namespaces';
import { seedStarterWorkspace } from '../starter-content';
import { jwtSecret, type AuthEnv } from '../auth';

const authRoutes = new Hono<AuthEnv>();

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

type RouteRow = { family_id: string; user_id: string; role: string };
type FamilyUserRow = {
  id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  email_verified: number;
};

// When SIGNUP_ENABLED is set it is authoritative and locks the Admin toggle;
// otherwise the instance setting decides.
async function signupEnabled(): Promise<boolean> {
  const env = process.env.SIGNUP_ENABLED?.trim().toLowerCase();
  if (env === 'true') return true;
  if (env === 'false') return false;
  const registry = await ensureRegistry();
  const res = await registry.execute({ sql: 'SELECT signup_enabled FROM app_settings WHERE id = 1 LIMIT 1', args: [] });
  const row = res.rows[0] as { signup_enabled: number } | undefined;
  return row ? Number(row.signup_enabled) === 1 : true;
}

// POST /register
authRoutes.post('/register', zValidator('json', registerSchema), async (c) => {
  try {
    const { email, password, firstName, lastName } = c.req.valid('json');
    const normalized = email.toLowerCase().trim();

    if (!(await signupEnabled())) {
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

    // Create the namespace first; any later failure rolls the whole thing back
    // so a family never exists without its routed owner.
    try {
      const familyDb = await provisionFamily(familyId, `${lastName} Family`);
      await familyDb.execute({
        sql: `INSERT INTO users (id, email, password_hash, first_name, last_name, email_verified, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        args: [userId, normalized, passwordHash, firstName, lastName, now, now],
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
        sql: `INSERT INTO user_routing (id, email, family_id, user_id, role, is_platform_admin, last_login_at, created_at, updated_at)
              VALUES (?, ?, ?, ?, 'owner', 0, ?, ?, ?)`,
        args: [randomUUID(), normalized, familyId, userId, now, now, now],
      });
    } catch (err) {
      await removeFamily(familyId).catch(() => {});
      throw err;
    }

    const token = jwt.sign({ userId, email: normalized, familyId, role: 'owner' }, jwtSecret(), {
      expiresIn: '30d',
    });

    return c.json({
      message: 'User registered successfully',
      token,
      user: { id: userId, email: normalized, firstName, lastName, emailVerified: true },
    });
  } catch (error) {
    c.get('log').error('registration failed', { err: error });
    return c.json({ error: 'Registration failed' }, 500);
  }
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

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      createdAt: user.created_at,
    },
    family: fam ? { id: fam.family_id, name: fam.name, code: fam.family_code, role: fam.role } : { id: familyId, role: 'member' },
  });
});

export { authRoutes };
