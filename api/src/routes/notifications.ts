// routes/notifications.ts
// Two routers:
//
//   notificationRoutes — the authenticated /api/v1/notifications surface: read
//   and update the caller's daily/weekly email digest preferences, and send a
//   preview digest to the caller's own address.
//
//   publicNotificationRoutes — GET/POST /api/notifications/unsubscribe/:token,
//   mounted *outside* /api/v1 and the JWT guard. It authenticates with a signed,
//   purpose-scoped token (see notifications.ts) so a digest footer can opt out
//   without a login, and returns a branded HTML page (or JSON).
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { AuthEnv } from '../auth';
import { getFamilyClient } from '../namespaces';
import { getAppSettings, smtpConfigured } from '../mail';
import { getHouseholdTimezone } from '../calendar-sync';
import {
  getNotificationPreferences,
  sendDigest,
  unsubscribeFromDigests,
  updateNotificationPreferences,
  verifyUnsubscribeToken,
  zonedClock,
} from '../notifications';

const notificationRoutes = new Hono<AuthEnv>();

const SCOPE = z.enum(['all', 'assigned_or_private', 'assigned', 'family']);
const APPROACHING = z.union([z.literal(1), z.literal(3), z.literal(7), z.literal(14)]);

const preferencesSchema = z.object({
  dailyEnabled: z.boolean().optional(),
  weeklyEnabled: z.boolean().optional(),
  deliveryHour: z.number().int().min(0).max(23).optional(),
  weeklyDay: z.number().int().min(0).max(6).optional(),
  scope: SCOPE.optional(),
  approachingDays: APPROACHING.optional(),
  includeOverdue: z.boolean().optional(),
  includeApproaching: z.boolean().optional(),
  includeStarredMyDay: z.boolean().optional(),
  includeWeeklySummary: z.boolean().optional(),
  skipWhenEmpty: z.boolean().optional(),
});

async function preferencesPayload(db: AuthEnv['Variables']['db'], userId: string) {
  const settings = await getAppSettings();
  return {
    preferences: await getNotificationPreferences(db, userId),
    timezone: await getHouseholdTimezone(db),
    smtpConfigured: smtpConfigured(settings),
  };
}

// GET /preferences — the caller's preferences plus household timezone and SMTP state.
notificationRoutes.get('/preferences', async (c) => {
  return c.json(await preferencesPayload(c.get('db'), c.get('userId')));
});

// PUT /preferences — a partial, validated update. Returns the same payload as GET.
notificationRoutes.put('/preferences', zValidator('json', preferencesSchema), async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  await updateNotificationPreferences(db, userId, c.req.valid('json'));
  c.get('log').info('notification preferences updated', {
    event: 'notification_preferences_updated',
    userId,
  });
  return c.json(await preferencesPayload(db, userId));
});

// POST /test — build and send a preview digest to the caller immediately.
notificationRoutes.post(
  '/test',
  zValidator('json', z.object({ cadence: z.enum(['daily', 'weekly']).optional() })),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const familyId = c.get('familyId');
    const settings = await getAppSettings();
    if (!smtpConfigured(settings)) {
      return c.json({ error: 'Outbound email (SMTP) is not configured on this instance yet.' }, 400);
    }

    const cadence = c.req.valid('json').cadence ?? 'daily';
    const timezone = await getHouseholdTimezone(db);
    const today = zonedClock(timezone).date;
    const prefs = await getNotificationPreferences(db, userId);

    try {
      const content = await sendDigest(
        db,
        familyId,
        userId,
        prefs,
        { cadence, today, timezone },
        settings,
      );
      const total =
        content.overdue.length +
        content.dueToday.length +
        content.approaching.length +
        content.starredMyDay.length;
      return c.json({
        message: `Preview ${cadence} digest sent.`,
        counts: {
          overdue: content.overdue.length,
          dueToday: content.dueToday.length,
          approaching: content.approaching.length,
          starredMyDay: content.starredMyDay.length,
          total,
        },
      });
    } catch (error) {
      return c.json(
        { error: `Could not send the preview digest: ${String((error as { message?: string })?.message ?? error).slice(0, 200)}` },
        500,
      );
    }
  },
);

// ---------------------------------------------------------------------------
// Public one-click unsubscribe (no JWT; signed purpose-scoped token)
// ---------------------------------------------------------------------------
const publicNotificationRoutes = new Hono();

const BRAND = { ink: '#241B18', teal: '#1F5E56', cream: '#FBF7F0', gold: '#F4C152' };

function unsubscribePage(opts: { ok: boolean; message: string }): string {
  const accent = opts.ok ? BRAND.teal : '#B4482F';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CribList notifications</title></head>
<body style="margin:0;background:${BRAND.cream};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
	<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="padding:48px 16px;">
		<tr><td align="center">
			<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
				style="max-width:460px;background:#FFFDF9;border-radius:16px;overflow:hidden;border:1px solid rgba(36,27,24,0.12);">
				<tr><td style="padding:18px 32px;background:${BRAND.teal};border-bottom:3px solid ${BRAND.gold};">
					<p style="margin:0;font:700 18px/1.1 'Avenir Next',-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#FFF9F0;">CribList</p>
				</td></tr>
				<tr><td style="padding:28px 32px 32px 32px;">
					<h1 style="margin:0 0 10px 0;font:700 22px/1.3 'Avenir Next',-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${accent};">${opts.ok ? 'You are unsubscribed' : 'This link did not work'}</h1>
					<p style="margin:0;font:400 15px/1.65 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${BRAND.ink};">${opts.message}</p>
					<p style="margin:20px 0 0 0;font:400 13px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
						<a href="/settings#notifications" style="color:${BRAND.ink};">Manage notification preferences</a>
					</p>
				</td></tr>
			</table>
		</td></tr>
	</table>
</body></html>`;
}

function wantsJson(accept: string | undefined): boolean {
  return Boolean(accept && accept.includes('application/json'));
}

async function handleUnsubscribe(c: any, token: string) {
  const verified = verifyUnsubscribeToken(token);
  if (!verified) {
    const message = 'This unsubscribe link is invalid or has expired. You can manage your digests from Settings in CribList.';
    if (wantsJson(c.req.header('Accept'))) return c.json({ error: message }, 400);
    return c.html(unsubscribePage({ ok: false, message }), 400);
  }

  let db;
  try {
    // Opening the family namespace also validates the familyId, so a token for
    // a family that no longer exists fails cleanly rather than throwing.
    db = getFamilyClient(verified.familyId);
  } catch {
    const message = 'This unsubscribe link is no longer valid.';
    if (wantsJson(c.req.header('Accept'))) return c.json({ error: message }, 400);
    return c.html(unsubscribePage({ ok: false, message }), 400);
  }

  await unsubscribeFromDigests(db, verified.userId);
  const message = 'You will no longer receive daily or weekly email digests. You can turn them back on any time from Settings.';
  if (wantsJson(c.req.header('Accept'))) return c.json({ message });
  return c.html(unsubscribePage({ ok: true, message }));
}

publicNotificationRoutes.get('/unsubscribe/:token', (c) => handleUnsubscribe(c, c.req.param('token')));
publicNotificationRoutes.post('/unsubscribe/:token', (c) => handleUnsubscribe(c, c.req.param('token')));

export { notificationRoutes, publicNotificationRoutes };
