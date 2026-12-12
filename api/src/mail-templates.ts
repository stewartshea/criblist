// mail-templates.ts
// All outbound email copy lives here instead of inline at the call sites, so
// branding, tone and layout change in exactly one place. Renderers are pure
// functions of their input (no clock, no env, no network) so they can be
// asserted in tests without a mail server.
//
// Colours mirror the CribList brand: deep crib teal header, warm cream paper,
// espresso ink, and sun-gold CTA accent.

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const BRAND = {
  ink: '#241B18',
  teal: '#1F5E56',
  cream: '#FBF7F0',
  gold: '#F4C152',
  muted: '#66544C',
} as const;

// Every interpolated value passes through here. Subjects and family names are
// attacker-controllable, and an unescaped "<" would let an inviter inject markup
// into mail that lands in someone else's inbox.
function esc(value: unknown): string {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

// Table-based rather than flex/grid: Outlook's Word engine ignores modern
// layout, and a call-to-action that collapses to an unstyled block is worse
// than no button at all.
function layout(opts: {
  preheader: string;
  heading: string;
  intro: string;
  cta?: { label: string; url: string };
  footnote?: string;
  closing: string;
}): string {
  const button = opts.cta
    ? `<tr><td style="padding:8px 32px 24px 32px;">
				<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
					<td bgcolor="${BRAND.gold}" style="border-radius:10px;">
						<a href="${esc(opts.cta.url)}" style="display:inline-block;padding:14px 28px;
							font:600 15px/1 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;
							color:${BRAND.ink};text-decoration:none;border-radius:10px;">${esc(opts.cta.label)}</a>
					</td>
				</tr></table>
			</td></tr>`
    : '';

  // The fallback URL is shown as selectable text so the email is still usable
  // in clients that strip the button or block remote images.
  const fallback = opts.cta
    ? `<p style="margin:0 0 24px 0;font:400 13px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${BRAND.muted};word-break:break-all;">
				Or paste this link into your browser:<br>
				<a href="${esc(opts.cta.url)}" style="color:${BRAND.ink};">${esc(opts.cta.url)}</a>
			</p>`
    : '';

  const footnote = opts.footnote
    ? `<p style="margin:0 0 16px 0;font:400 13px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${BRAND.muted};">${esc(opts.footnote)}</p>`
    : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.heading)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.cream};">
	<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(opts.preheader)}</span>
	<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.cream};padding:32px 12px;">
		<tr><td align="center">
			<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
				style="max-width:520px;background:#FFFDF9;border-radius:16px;overflow:hidden;
				border:1px solid rgba(36,27,24,0.12);">
				<tr><td style="padding:18px 32px;background:${BRAND.teal};border-bottom:3px solid ${BRAND.gold};">
					<p style="margin:0 0 4px 0;font:700 18px/1.1 'Avenir Next',-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;
					letter-spacing:0.02em;color:#FFF9F0;">CribList</p>
					<p style="margin:0;font:700 11px/1 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;
					letter-spacing:0.14em;text-transform:uppercase;color:${BRAND.gold};">Family Lists &amp; Boards</p>
				</td></tr>
				<tr><td style="padding:28px 32px 0 32px;">
					<h1 style="margin:0 0 12px 0;font:700 24px/1.25 'Avenir Next',-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${BRAND.ink};">${esc(opts.heading)}</h1>
					<p style="margin:0;font:400 15px/1.65 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${BRAND.ink};">${esc(opts.intro)}</p>
				</td></tr>
				${button}
				<tr><td style="padding:0 32px 32px 32px;">
					${fallback}
					${footnote}
					<p style="margin:0;font:400 15px/1.65 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${BRAND.ink};">${esc(opts.closing)}</p>
				</td></tr>
			</table>
			<p style="margin:16px 0 0 0;font:400 12px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${BRAND.muted};">
				Sent by CribList &middot; if this wasn't you, no action is needed.
			</p>
		</td></tr>
	</table>
</body></html>`;
}

function greeting(name?: string | null): string {
  const trimmed = String(name ?? '').trim();
  return trimmed ? `Hi ${trimmed},` : 'Hi,';
}

export function renderVerifyEmail(opts: { firstName?: string | null; url: string }): RenderedEmail {
  return {
    subject: 'Verify your CribList email',
    text: [
      greeting(opts.firstName),
      '',
      'Confirm your CribList account by opening the link below (valid 24 hours):',
      opts.url,
      '',
      'If you did not create this account, you can ignore this email.',
    ].join('\n'),
    html: layout({
      preheader: 'Confirm your email address to finish setting up CribList.',
      heading: 'Confirm your email',
      intro: `${greeting(opts.firstName)} confirm your email address to finish setting up your CribList account. This link is valid for 24 hours.`,
      cta: { label: 'Verify my email', url: opts.url },
      footnote: 'If you did not create this account, you can ignore this email.',
      closing: 'Talk soon,',
    }),
  };
}

export function renderPasswordResetEmail(opts: { firstName?: string | null; url: string }): RenderedEmail {
  return {
    subject: 'Reset your CribList password',
    text: [
      greeting(opts.firstName),
      '',
      'Reset your CribList password by opening the link below:',
      opts.url,
      '',
      'If you did not request a password reset, you can ignore this email — your password stays as it is.',
    ].join('\n'),
    html: layout({
      preheader: 'A password reset was requested for your CribList account.',
      heading: 'Reset your password',
      intro: `${greeting(opts.firstName)} someone requested a password reset for your CribList account. Use the button below to choose a new one.`,
      cta: { label: 'Reset my password', url: opts.url },
      footnote: 'If you did not request this, ignore this email — your password stays as it is.',
      closing: 'Talk soon,',
    }),
  };
}

export function renderFamilyInviteEmail(opts: {
  inviterName?: string | null;
  familyName: string;
  url: string;
}): RenderedEmail {
  const from = String(opts.inviterName ?? '').trim() || 'Someone';
  return {
    subject: `${from} invited you to join ${opts.familyName} on CribList`,
    text: [
      greeting(null),
      '',
      `${from} invited you to join "${opts.familyName}" on CribList, so you can share lists, projects, and boards with the family.`,
      '',
      'Accept the invitation by opening the link below:',
      opts.url,
      '',
      "You'll need to be signed in to CribList with the email address this invitation was sent to.",
      '',
      'If you were not expecting this, you can ignore this email.',
    ].join('\n'),
    html: layout({
      preheader: `${from} invited you to join ${opts.familyName} on CribList.`,
      heading: `Join ${opts.familyName}`,
      intro: `${from} invited you to join “${opts.familyName}” on CribList, so you can share lists, projects, and boards with the family.`,
      cta: { label: 'Accept invitation', url: opts.url },
      footnote:
        "You'll need to be signed in to CribList with the email address this invitation was sent to. If you were not expecting this, you can ignore this email.",
      closing: 'Talk soon,',
    }),
  };
}

// ---------------------------------------------------------------------------
// Daily & weekly task digests
// ---------------------------------------------------------------------------

/** One task as it appears in a digest section. */
export interface DigestTaskLine {
  title: string;
  containerTitle?: string | null;
  priority?: string | null;
  dueDate?: string | null;
  /** Whole days past due, when the task is overdue. */
  overdueDays?: number | null;
}

export interface DigestWeeklySummary {
  completedCount: number;
  completed: DigestTaskLine[];
  addedCount: number;
}

export interface TaskDigestEmailOptions {
  cadence: 'daily' | 'weekly';
  firstName?: string | null;
  /** The household's IANA timezone, shown so the reader knows the reference frame. */
  timezone: string;
  /** Local `YYYY-MM-DD` the digest was assembled for. */
  today: string;
  overdue: DigestTaskLine[];
  dueToday: DigestTaskLine[];
  approaching: DigestTaskLine[];
  approachingDays: number;
  starredMyDay: DigestTaskLine[];
  weekly?: DigestWeeklySummary | null;
  openUrl: string;
  manageUrl: string;
  unsubscribeUrl: string;
}

const FONT = "-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif";

function priorityTag(priority?: string | null): string {
  if (priority !== 'high' && priority !== 'urgent') return '';
  const urgent = priority === 'urgent';
  return `<span style="display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;font:700 10px/1.6 ${FONT};letter-spacing:0.06em;text-transform:uppercase;background:${
    urgent ? '#F6D9D3' : '#FBEBC8'
  };color:${BRAND.ink};">${urgent ? 'Urgent' : 'High'}</span>`;
}

function dueMeta(task: DigestTaskLine): string {
  const bits: string[] = [];
  if (task.containerTitle) bits.push(esc(task.containerTitle));
  if (task.dueDate) {
    bits.push(
      task.overdueDays && task.overdueDays > 0
        ? `${esc(task.dueDate)} &middot; ${task.overdueDays}d overdue`
        : esc(task.dueDate),
    );
  }
  return bits.join(' &middot; ');
}

function digestTaskRows(tasks: DigestTaskLine[]): string {
  return tasks
    .map((task) => {
      const meta = dueMeta(task);
      return `<tr><td style="padding:10px 0;border-bottom:1px solid rgba(36,27,24,0.08);">
				<p style="margin:0;font:600 15px/1.4 ${FONT};color:${BRAND.ink};">${esc(task.title)}${priorityTag(task.priority)}</p>
				${meta ? `<p style="margin:2px 0 0 0;font:400 12px/1.5 ${FONT};color:${BRAND.muted};">${meta}</p>` : ''}
			</td></tr>`;
    })
    .join('');
}

function digestSection(opts: { heading: string; note?: string; accent: string; tasks: DigestTaskLine[] }): string {
  if (opts.tasks.length === 0) return '';
  const note = opts.note
    ? `<p style="margin:2px 0 0 0;font:400 12px/1.5 ${FONT};color:${BRAND.muted};">${esc(opts.note)}</p>`
    : '';
  return `<tr><td style="padding:20px 32px 0 32px;">
			<p style="margin:0;font:700 13px/1.3 ${FONT};letter-spacing:0.08em;text-transform:uppercase;color:${opts.accent};">
				${esc(opts.heading)} <span style="color:${BRAND.muted};">(${opts.tasks.length})</span>
			</p>
			${note}
			<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${digestTaskRows(opts.tasks)}</table>
		</td></tr>`;
}

function digestStat(label: string, value: number, accent: string): string {
  return `<td width="33%" align="center" style="padding:10px 4px;">
			<p style="margin:0;font:700 22px/1 ${FONT};color:${accent};">${value}</p>
			<p style="margin:4px 0 0 0;font:600 11px/1.3 ${FONT};letter-spacing:0.06em;text-transform:uppercase;color:${BRAND.muted};">${esc(label)}</p>
		</td>`;
}

function digestText(opts: TaskDigestEmailOptions): string {
  const lines: string[] = [greeting(opts.firstName), ''];
  const heading =
    opts.cadence === 'weekly'
      ? `Your CribList weekly digest for ${opts.today} (${opts.timezone})`
      : `Your CribList daily briefing for ${opts.today} (${opts.timezone})`;
  lines.push(heading, '');

  const section = (title: string, tasks: DigestTaskLine[], note?: string) => {
    if (tasks.length === 0) return;
    lines.push(`${title} (${tasks.length})${note ? ` — ${note}` : ''}`);
    for (const task of tasks) {
      const meta = [task.containerTitle, task.dueDate].filter(Boolean).join(' · ');
      lines.push(`- ${task.title}${meta ? `  (${meta})` : ''}`);
    }
    lines.push('');
  };

  section('OVERDUE', opts.overdue);
  section('DUE TODAY', opts.dueToday);
  section(`COMING UP (next ${opts.approachingDays} day${opts.approachingDays === 1 ? '' : 's'})`, opts.approaching);
  section('MY DAY & STARRED', opts.starredMyDay);
  if (opts.weekly) {
    lines.push(`WEEKLY RECAP`);
    lines.push(`- ${opts.weekly.completedCount} task(s) completed in the last 7 days`);
    for (const task of opts.weekly.completed) lines.push(`  ✓ ${task.title}`);
    lines.push(`- ${opts.weekly.addedCount} task(s) added in the last 7 days`);
    lines.push('');
  }

  const anyContent =
    opts.overdue.length +
      opts.dueToday.length +
      opts.approaching.length +
      opts.starredMyDay.length +
      (opts.weekly ? opts.weekly.completedCount + opts.weekly.addedCount : 0) >
    0;
  if (!anyContent) lines.push('Nothing needs your attention right now — nice work.', '');

  lines.push(`Open CribList: ${opts.openUrl}`);
  lines.push(`Manage notification preferences: ${opts.manageUrl}`);
  lines.push(`Unsubscribe from these digests: ${opts.unsubscribeUrl}`);
  lines.push('', 'Talk soon,');
  return lines.join('\n');
}

/**
 * The daily/weekly digest email. A pure function of its input (no clock, no
 * env) so the bucketing done in notifications.ts can be asserted without a
 * mail server. Every interpolated value passes through `esc()`.
 */
export function renderTaskDigestEmail(opts: TaskDigestEmailOptions): RenderedEmail {
  const cadenceLabel = opts.cadence === 'weekly' ? 'Weekly digest' : 'Daily briefing';
  const subject =
    opts.cadence === 'weekly'
      ? `CribList weekly digest — ${opts.today}`
      : `CribList daily digest — ${opts.today}`;

  const statRow = `<tr><td style="padding:20px 32px 0 32px;">
			<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
				style="background:${BRAND.cream};border-radius:12px;border:1px solid rgba(36,27,24,0.08);">
				<tr>
					${digestStat('Overdue', opts.overdue.length, '#B4482F')}
					${digestStat('Due today', opts.dueToday.length, BRAND.teal)}
					${digestStat('Coming up', opts.approaching.length, BRAND.gold)}
				</tr>
			</table>
		</td></tr>`;

  const sections =
    statRow +
    digestSection({ heading: 'Overdue', accent: '#B4482F', tasks: opts.overdue }) +
    digestSection({ heading: 'Due today', accent: BRAND.teal, tasks: opts.dueToday }) +
    digestSection({
      heading: 'Coming up',
      note: `Due in the next ${opts.approachingDays} day${opts.approachingDays === 1 ? '' : 's'}.`,
      accent: BRAND.gold,
      tasks: opts.approaching,
    }) +
    digestSection({ heading: 'My Day & Starred', accent: BRAND.teal, tasks: opts.starredMyDay });

  const weeklySection = opts.weekly
    ? `<tr><td style="padding:20px 32px 0 32px;">
				<p style="margin:0;font:700 13px/1.3 ${FONT};letter-spacing:0.08em;text-transform:uppercase;color:${BRAND.ink};">
					Weekly recap
				</p>
				<p style="margin:4px 0 0 0;font:400 14px/1.6 ${FONT};color:${BRAND.ink};">
					${opts.weekly.completedCount} task${opts.weekly.completedCount === 1 ? '' : 's'} completed and
					${opts.weekly.addedCount} added in the last 7 days.
				</p>
				${
          opts.weekly.completed.length > 0
            ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${digestTaskRows(
                opts.weekly.completed,
              )}</table>`
            : ''
        }
			</td></tr>`
    : '';

  const anyContent =
    opts.overdue.length +
      opts.dueToday.length +
      opts.approaching.length +
      opts.starredMyDay.length +
      (opts.weekly ? opts.weekly.completedCount + opts.weekly.addedCount : 0) >
    0;
  const emptyNote = anyContent
    ? ''
    : `<tr><td style="padding:20px 32px 0 32px;">
			<p style="margin:0;font:400 15px/1.65 ${FONT};color:${BRAND.ink};">Nothing needs your attention right now — nice work.</p>
		</td></tr>`;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(cadenceLabel)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.cream};">
	<span style="display:none;max-height:0;overflow:hidden;opacity:0;">Your CribList ${opts.cadence} digest for ${esc(opts.today)}.</span>
	<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.cream};padding:32px 12px;">
		<tr><td align="center">
			<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
				style="max-width:520px;background:#FFFDF9;border-radius:16px;overflow:hidden;
				border:1px solid rgba(36,27,24,0.12);">
				<tr><td style="padding:18px 32px;background:${BRAND.teal};border-bottom:3px solid ${BRAND.gold};">
					<p style="margin:0 0 4px 0;font:700 18px/1.1 'Avenir Next',${FONT};
					letter-spacing:0.02em;color:#FFF9F0;">CribList</p>
					<p style="margin:0;font:700 11px/1 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;
					letter-spacing:0.14em;text-transform:uppercase;color:${BRAND.gold};">${esc(cadenceLabel)}</p>
				</td></tr>
				<tr><td style="padding:28px 32px 0 32px;">
					<h1 style="margin:0 0 12px 0;font:700 24px/1.25 'Avenir Next',${FONT};color:${BRAND.ink};">${esc(
            opts.cadence === 'weekly' ? 'Your week in CribList' : 'Good morning',
          )}</h1>
					<p style="margin:0;font:400 15px/1.65 ${FONT};color:${BRAND.ink};">
						${esc(greeting(opts.firstName))} here is what is on your plate for ${esc(opts.today)} (${esc(opts.timezone)}).
					</p>
				</td></tr>
				${emptyNote}
				${sections}
				${weeklySection}
				<tr><td style="padding:24px 32px 0 32px;">
					<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
						<td bgcolor="${BRAND.gold}" style="border-radius:10px;">
							<a href="${esc(opts.openUrl)}" style="display:inline-block;padding:14px 28px;
								font:600 15px/1 ${FONT};color:${BRAND.ink};text-decoration:none;border-radius:10px;">Open CribList</a>
						</td>
					</tr></table>
				</td></tr>
				<tr><td style="padding:20px 32px 32px 32px;">
					<p style="margin:0 0 8px 0;font:400 13px/1.6 ${FONT};color:${BRAND.muted};">
						<a href="${esc(opts.manageUrl)}" style="color:${BRAND.ink};">Manage notification preferences</a>
					</p>
					<p style="margin:0;font:400 13px/1.6 ${FONT};color:${BRAND.muted};">
						<a href="${esc(opts.unsubscribeUrl)}" style="color:${BRAND.muted};">Unsubscribe from these digests</a>
					</p>
				</td></tr>
			</table>
			<p style="margin:16px 0 0 0;font:400 12px/1.6 ${FONT};color:${BRAND.muted};">
				Sent by CribList &middot; you are receiving this because you enabled email digests.
			</p>
		</td></tr>
	</table>
</body></html>`;

  return { subject, text: digestText(opts), html };
}

export function renderSmtpTestEmail(opts: { to: string }): RenderedEmail {
  return {
    subject: 'CribList — SMTP test',
    text: [
      'This is a test email from CribList.',
      '',
      `SMTP is configured correctly. Delivered to ${opts.to}.`,
    ].join('\n'),
    html: layout({
      preheader: 'Your CribList outbound email settings are working.',
      heading: 'Email is working',
      intro:
        'This is a test message from CribList, sent to confirm your outbound email settings are configured correctly.',
      footnote: `Delivered to ${opts.to}. You can close this message — nothing else to do.`,
      closing: 'Talk soon,',
    }),
  };
}
