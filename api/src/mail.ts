// mail.ts
// Outbound email: reading the instance's SMTP settings, and sending a message
// through nodemailer. The instance settings row (app_settings) is the source of
// truth; the SMTP_* environment variables act as a seed/fallback so an operator
// can configure a fresh instance from their .env without opening the Admin
// panel first.
import nodemailer from 'nodemailer';
import { ensureRegistry } from './namespaces';

export interface AppSettings {
  id: number;
  signup_enabled: number;
  email_verification: number;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_user: string | null;
  smtp_pass: string | null;
  smtp_from: string | null;
  updated_at?: string;
}

// Optional SMTP_* environment variables, read once so every caller sees the
// same fallback. Empty strings are treated as unset (docker compose passes an
// empty value when the variable is declared but blank in .env).
function envSmtp(): {
  host: string | null;
  port: number | null;
  user: string | null;
  pass: string | null;
  from: string | null;
} {
  const str = (v: string | undefined) => {
    const t = v?.trim();
    return t ? t : null;
  };
  const rawPort = str(process.env.SMTP_PORT);
  const port = rawPort && /^\d+$/.test(rawPort) ? Number(rawPort) : null;
  return {
    host: str(process.env.SMTP_HOST),
    port,
    user: str(process.env.SMTP_USER),
    pass: str(process.env.SMTP_PASS),
    from: str(process.env.SMTP_FROM),
  };
}

export async function getAppSettings(): Promise<AppSettings> {
  const registry = await ensureRegistry();
  const res = await registry.execute({ sql: 'SELECT * FROM app_settings WHERE id = 1 LIMIT 1', args: [] });
  let row = res.rows[0] as unknown as AppSettings | undefined;
  if (!row) {
    await registry.execute({ sql: 'INSERT OR IGNORE INTO app_settings (id) VALUES (1)', args: [] });
    const retry = await registry.execute({ sql: 'SELECT * FROM app_settings WHERE id = 1 LIMIT 1', args: [] });
    row = retry.rows[0] as unknown as AppSettings;
  }
  // Fill any unset SMTP value from the environment without persisting it here:
  // an operator who later saves from the Admin panel writes the value for good,
  // and clearing a field there is never silently undone by the env fallback
  // (a DB value of '' is falsy but present — see seedSmtpFromEnv below).
  const env = envSmtp();
  if (!row.smtp_host && env.host) row.smtp_host = env.host;
  if (!row.smtp_port && env.port) row.smtp_port = env.port;
  if (!row.smtp_user && env.user) row.smtp_user = env.user;
  if (!row.smtp_pass && env.pass) row.smtp_pass = env.pass;
  if (!row.smtp_from && env.from) row.smtp_from = env.from;
  return row;
}

/**
 * Persist the SMTP_* environment variables into app_settings the first time a
 * registry has no SMTP host. Run at boot so an operator's .env seeds a fresh
 * instance; a value already saved in the Admin panel always wins.
 */
export async function seedSmtpFromEnv(): Promise<void> {
  const env = envSmtp();
  if (!env.host) return;
  const registry = await ensureRegistry();
  const res = await registry.execute({ sql: 'SELECT smtp_host FROM app_settings WHERE id = 1 LIMIT 1', args: [] });
  const current = res.rows[0] as { smtp_host: string | null } | undefined;
  if (current?.smtp_host) return;
  await registry.execute({
    sql: `UPDATE app_settings
            SET smtp_host = ?, smtp_port = COALESCE(smtp_port, ?), smtp_user = COALESCE(?, smtp_user),
                smtp_pass = COALESCE(?, smtp_pass), smtp_from = COALESCE(?, smtp_from), updated_at = ?
          WHERE id = 1`,
    args: [env.host, env.port ?? 587, env.user, env.pass, env.from, new Date().toISOString()],
  });
}

export function smtpConfigured(s: AppSettings): boolean {
  return !!(s.smtp_host && s.smtp_port);
}

// Effective signup policy. The SIGNUP_ENABLED env var is authoritative when
// set (e.g. SIGNUP_ENABLED=false hard-disables registration and cannot be
// overridden from the Admin panel); otherwise the DB setting applies so the
// toggle keeps working for operators who do not set the env var.
export function effectiveSignup(s: { signup_enabled: number }): { enabled: boolean; envLocked: boolean } {
  const env = process.env.SIGNUP_ENABLED;
  if (env !== undefined && env !== '') {
    return { enabled: String(env).toLowerCase() === 'true' || String(env) === '1', envLocked: true };
  }
  return { enabled: Number(s.signup_enabled ?? 1) === 1, envLocked: false };
}

// Nodemailer defaults to a 120s connection timeout; a firewalled SMTP port would
// otherwise make every mail-sending request hang for two minutes.
const SMTP_CONNECT_TIMEOUT_MS = 10_000;
const SMTP_SOCKET_TIMEOUT_MS = 20_000;

export interface MailContent {
  subject: string;
  text: string;
  html?: string;
}

export async function sendMail(s: AppSettings, to: string, message: MailContent): Promise<void> {
  if (!smtpConfigured(s)) {
    throw new Error('SMTP is not configured');
  }
  const transporter = nodemailer.createTransport({
    host: s.smtp_host!,
    port: s.smtp_port!,
    secure: s.smtp_port === 465,
    auth: s.smtp_user && s.smtp_pass ? { user: s.smtp_user, pass: s.smtp_pass } : undefined,
    connectionTimeout: SMTP_CONNECT_TIMEOUT_MS,
    socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
  });
  const from = s.smtp_from || `CribList <criblist@${s.smtp_host}>`;
  await transporter.sendMail({
    from,
    to,
    subject: message.subject,
    text: message.text,
    ...(message.html ? { html: message.html } : {}),
  });
}

export function baseUrl(): string {
  const url = process.env.PUBLIC_URL || process.env.FRONTEND_URL || 'http://localhost:3011';
  return url.replace(/\/$/, '');
}
