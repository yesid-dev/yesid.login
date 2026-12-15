import type { Env } from '../../env.ts';
import { postResend, type MailPayload } from './email.ts';

export type AlertKind = 'retention' | 'code-email' | 'welcome-email' | 'owner-notice' | 'old-address-notice' | 'security-notice' | 'github-rate' | 'sms-cap' | 'sms-delivery';
const HOUR_MS = 3600 * 1000;
/** Used only when the database itself is down, which is when an alert matters most. */
const isolateSent = new Map<AlertKind, number>();

/** One alert per kind per rolling hour; falls back to an isolate limit on DB outage and releases its claim on Resend refusal. */
export async function alertFailure(env: Env, kind: AlertKind, status?: number): Promise<void> {
  if (!env.ALERT_EMAIL) return;
  let claimed: number | undefined;
  try {
    const claim = await env.DB.prepare(`INSERT INTO alert_throttle(kind,sent_at) VALUES (?,unixepoch())
   ON CONFLICT(kind) DO UPDATE SET sent_at=unixepoch() WHERE sent_at <= unixepoch()-3600 RETURNING sent_at`).bind(kind).first<{ sent_at: number }>();
    if (!claim) return;
    claimed = claim.sent_at;
  } catch {
    const last = isolateSent.get(kind);
    if (last !== undefined && Date.now() - last < HOUR_MS) return;
    isolateSent.set(kind, Date.now());
  }
  const result = await postResend(env, { to: env.ALERT_EMAIL, subject: 'Login service failure', text: `Failure: ${kind}${status === undefined ? '' : `; HTTP ${status}`}` }, 'Alert email');
  if (result.ok || claimed === undefined) return;
  try { await env.DB.prepare('DELETE FROM alert_throttle WHERE kind = ? AND sent_at = ?').bind(kind, claimed).run(); }
  catch { console.error('Alert claim not released'); }
}

/** Sends a transactional email through Resend and alerts the Operator on refusal or outage. */
export async function deliverMail(env: Env, payload: MailPayload, options: { label: string; alertKind: AlertKind; idempotencyKey?: string; ctx?: ExecutionContext }): Promise<boolean> {
  const result = await postResend(env, payload, options.label, options.idempotencyKey);
  if (result.ok) return true;
  const alert = alertFailure(env, options.alertKind, result.status);
  if (options.ctx) options.ctx.waitUntil(alert); else await alert;
  return false;
}
