import { deliverMail } from './alerts.ts';
import type { createAuth } from './auth.ts';
import { emailLanguage, securityNoticeEmail, type SecurityNotice } from './email.ts';
import type { Env } from './env.ts';
import { hashPassword, PASSWORD_MAX, PASSWORD_MIN, passwordBreached } from './password.ts';
import { maskPhone } from './phone.ts';
import { denied, json, sameCodeFailure } from './responses.ts';
import { claimCodeCheck } from './code-requests.ts';
import { checkSecondFactor, confirmTwoStep, renewRecoveryCodes, startTwoStep, turnOffTwoStep, twoStepState } from './second-factor.ts';
import { securityPhone, smsEnabled } from './sms.ts';

/** How long a confirmation lets this session change sign-in methods. */
export const ELEVATION_SECONDS = 10 * 60;
export const PASSKEY_LIMIT = 10;

export interface SecurityMember { id: string; email: string; sessionId: string; siteSlug: string }

/** Whether this session confirmed it is the person within the last ten minutes. */
export const isElevated = async (db: D1Database, sessionId: string): Promise<boolean> =>
  !!await db.prepare('SELECT 1 FROM session WHERE id = ? AND elevated_until > unixepoch()').bind(sessionId).first();

export const passkeyCount = async (db: D1Database, userId: string): Promise<number> =>
  (await db.prepare('SELECT count(*) AS n FROM passkey WHERE "userId" = ?').bind(userId).first<{ n: number }>())?.n ?? 0;

/**
 * The signed-in person's sign-in methods. They belong to the person, so they serve every Site and yesid.dev service,
 * while this page still requires a session bound to a Site like every other signed-in page.
 *
 * - GET `/auth/security`: methods and how long the current confirmation lasts.
 * - POST `/auth/security/confirm` `{ code }`: opens a ten-minute window. With two-step verification on, the code comes
 *   from the authenticator app (or is a recovery code), because the mailbox alone must not undo the second step.
 *   Otherwise it is a code sent to the current address by `/auth/api/email-otp/send-verification-otp`
 *   (`X-Login-Purpose: security`).
 * Inside that window only:
 * - DELETE `/auth/security/passkeys/<id>`: removes one of the person's passkeys.
 * - POST `/auth/security/two-step`, then POST `/auth/security/two-step/confirm` `{ code }`: turns two-step verification
 *   on and returns ten recovery codes; POST `/auth/security/two-step/recovery-codes` replaces them; DELETE turns it off.
 * - PUT `/auth/security/password` `{ password }` sets or replaces the optional password; DELETE removes it.
 */
export async function security(request: Request, env: Env, ctx: ExecutionContext, auth: ReturnType<typeof createAuth>, member: SecurityMember, suffix: string): Promise<Response> {
  if (suffix === '') {
    if (request.method !== 'GET') return denied('Not allowed', 405);
    const sms = smsEnabled(env);
    const [passkeys, window, twoStep, password, phoneRow] = await Promise.all([
      env.DB.prepare('SELECT id, name, "createdAt" AS createdAt, "backedUp" AS backedUp FROM passkey WHERE "userId" = ? ORDER BY "createdAt", id').bind(member.id).all(),
      env.DB.prepare('SELECT max(0, coalesce(elevated_until, 0) - unixepoch()) AS seconds FROM session WHERE id = ?').bind(member.sessionId).first<{ seconds: number }>(),
      twoStepState(env.DB, member.id),
      env.DB.prepare(`SELECT 1 FROM account WHERE "userId" = ? AND "providerId" = 'credential' AND password IS NOT NULL`).bind(member.id).first(),
      env.DB.prepare('SELECT phone_number FROM user WHERE id = ?').bind(member.id).first<{ phone_number: string | null }>()
    ]);
    return json({
      email: member.email, confirmedFor: window?.seconds ?? 0, passkeys: passkeys.results.map(row => ({ ...row, backedUp: !!row.backedUp })),
      ...twoStep, password: !!password, sms, phone: phoneRow?.phone_number ? maskPhone(phoneRow.phone_number) : null
    });
  }
  if (suffix === '/confirm') {
    if (request.method !== 'POST') return denied('Not allowed', 405);
    if (!await claimCodeCheck(env.DB, env.BETTER_AUTH_SECRET, request)) return denied('Try later', 429);
    let code: unknown;
    try { code = (await request.json() as { code?: unknown } | null)?.code; } catch { return denied('Invalid request', 400); }
    if (typeof code !== 'string' || code.length > 32) return denied('Invalid or expired code', 400);
    const app = await checkSecondFactor(env.DB, env.BETTER_AUTH_SECRET, member.id, code);
    if (app === 'locked') return denied('Try later', 429);
    if (app === 'ok') return elevate(env, member);
    if (app === 'invalid' || !/^\d{6}$/.test(code)) return denied('Invalid or expired code', 400);
    // The address comes from the session, never from the request: only the person's own mailbox can confirm. Only the
    // client address passes on, for the per-IP limit: no cookie or token reaches the library on this internal call.
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const ip = request.headers.get('cf-connecting-ip');
    if (ip) headers.set('cf-connecting-ip', ip);
    const response = await auth.handler(new Request(new URL('/auth/api/email-otp/verify-email', request.url), {
      method: 'POST', headers, body: JSON.stringify({ email: member.email, otp: code })
    }));
    return response.ok ? elevate(env, member) : sameCodeFailure(response);
  }
  if (suffix === '/two-step' || suffix.startsWith('/two-step/') || suffix === '/password') {
    if (!await isElevated(env.DB, member.sessionId)) return denied('Confirmation required', 403);
    const response = await (suffix === '/password' ? password(request, env, member) : twoStep(request, env, member, suffix));
    // A new way in, or one fewer step, is announced to the current address at once.
    const notice: SecurityNotice | undefined = !response.ok ? undefined
      : suffix === '/password' && request.method === 'PUT' ? 'password-set'
      : suffix === '/two-step' && request.method === 'DELETE' ? 'two-step-off' : undefined;
    if (notice) ctx.waitUntil(deliverMail(env, { to: member.email, ...securityNoticeEmail(notice, emailLanguage(request.headers.get('X-Login-Language'))) },
      { label: 'Security notice', alertKind: 'security-notice' }));
    return response;
  }
  if (suffix === '/phone' || suffix === '/phone/confirm') {
    if (!smsEnabled(env) && !(suffix === '/phone' && request.method === 'DELETE')) return denied('Not found', 404);
    if (!await isElevated(env.DB, member.sessionId)) return denied('Confirmation required', 403);
    return securityPhone(request, new URL(request.url), env, ctx, member, suffix);
  }
  const passkey = suffix.match(/^\/passkeys\/([\w-]{1,128})$/)?.[1];
  if (passkey) {
    if (request.method !== 'DELETE') return denied('Not allowed', 405);
    if (!await isElevated(env.DB, member.sessionId)) return denied('Confirmation required', 403);
    const removed = await env.DB.prepare('DELETE FROM passkey WHERE id = ? AND "userId" = ?').bind(passkey, member.id).run();
    return removed.meta.changes ? json({ success: true }) : denied('Not found', 404);
  }
  return denied('Not found', 404);
}

const signOutOthers = (env: Env, member: SecurityMember) =>
  env.DB.prepare('DELETE FROM session WHERE "userId" = ? AND id <> ?').bind(member.id, member.sessionId).run();

async function elevate(env: Env, member: SecurityMember): Promise<Response> {
  await env.DB.prepare('UPDATE session SET elevated_until = unixepoch() + ? WHERE id = ?').bind(ELEVATION_SECONDS, member.sessionId).run();
  return json({ success: true, confirmedFor: ELEVATION_SECONDS });
}

async function readField(request: Request, name: string): Promise<unknown> {
  try { return (await request.json() as Record<string, unknown> | null)?.[name]; } catch { return undefined; }
}

async function twoStep(request: Request, env: Env, member: SecurityMember, suffix: string): Promise<Response> {
  const secret = env.BETTER_AUTH_SECRET;
  if (suffix === '/two-step' && request.method === 'POST') {
    const started = await startTwoStep(env.DB, secret, member.id, member.email);
    return started ? json(started) : denied('Two-step verification is already on', 409);
  }
  if (suffix === '/two-step' && request.method === 'DELETE') return await turnOffTwoStep(env.DB, member.id) ? json({ success: true }) : denied('Not found', 404);
  if (request.method !== 'POST') return denied('Not allowed', 405);
  if (suffix === '/two-step/confirm') {
    const code = await readField(request, 'code');
    const recoveryCodes = typeof code === 'string' && code.length <= 32 ? await confirmTwoStep(env.DB, secret, member.id, code) : undefined;
    if (!recoveryCodes) return denied('Invalid or expired code', 400);
    // Sessions from before owe no second step, so they end: a token taken earlier cannot outlive the new protection.
    await signOutOthers(env, member);
    return json({ recoveryCodes });
  }
  if (suffix === '/two-step/recovery-codes') {
    const recoveryCodes = await renewRecoveryCodes(env.DB, secret, member.id);
    return recoveryCodes ? json({ recoveryCodes }) : denied('Not found', 404);
  }
  return denied('Not found', 404);
}

/** Setting a password screens it against known breaches; replacing one signs out the person's other sessions. */
async function password(request: Request, env: Env, member: SecurityMember): Promise<Response> {
  if (request.method === 'DELETE') {
    const removed = await env.DB.prepare(`DELETE FROM account WHERE "userId" = ? AND "providerId" = 'credential'`).bind(member.id).run();
    return removed.meta.changes ? json({ success: true }) : denied('Not found', 404);
  }
  if (request.method !== 'PUT') return denied('Not allowed', 405);
  const value = await readField(request, 'password');
  if (typeof value !== 'string' || value.length < PASSWORD_MIN || value.length > PASSWORD_MAX) return denied('Password must be 12 to 128 characters', 400);
  if (await passwordBreached(value) === 'breached') return denied('Password found in a data breach', 422);
  const hash = await hashPassword(value), now = new Date().toISOString();
  const existed = !!await env.DB.prepare(`SELECT 1 FROM account WHERE "userId" = ? AND "providerId" = 'credential'`).bind(member.id).first();
  // One credential row per person (index account_user_credential), so simultaneous saves cannot leave two passwords.
  await env.DB.prepare(`INSERT INTO account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") VALUES (?, ?, 'credential', ?, ?, ?, ?)
    ON CONFLICT ("userId") WHERE "providerId" = 'credential' DO UPDATE SET password = excluded.password, "updatedAt" = excluded."updatedAt"`)
    .bind(crypto.randomUUID(), member.id, member.id, hash, now, now).run();
  if (existed) await signOutOthers(env, member);
  return json({ success: true });
}
