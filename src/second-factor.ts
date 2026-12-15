import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import type { createAuth } from './auth.ts';
import { keyedDigest } from './code-requests.ts';
import type { Env } from './env.ts';
import { confirmInvitations } from './invitations.ts';
import { denied, json } from './responses.ts';
import { matchStep, newRecoveryCodes, newTotpSecret, normalizeRecoveryCode, otpauthUri } from './totp.ts';

const MAX_FAILURES = 5;
const LOCK_SECONDS = 15 * 60;
/** Tells the sign-in page that the new session still owes its second step. */
export const SECOND_STEP_HEADER = 'X-Login-Second-Factor';

export type TwoStep = 'off' | 'pending' | 'on';
type Factor = { secret: string; last_step: number | null; confirmed: number; locked: number };

const recoveryDigest = (secret: string, code: string) => keyedDigest(secret, 'recovery-code', code);
const factor = (db: D1Database, userId: string) => db.prepare(`SELECT secret, last_step, confirmed_at IS NOT NULL AS confirmed,
  coalesce(locked_until > unixepoch(), 0) AS locked FROM totp_factor WHERE user_id = ?`).bind(userId).first<Factor>();

export async function twoStepState(db: D1Database, userId: string): Promise<{ twoStep: TwoStep; recoveryLeft: number }> {
  const row = await db.prepare(`SELECT (SELECT confirmed_at IS NOT NULL FROM totp_factor WHERE user_id = ?1) AS confirmed,
    (SELECT count(*) FROM recovery_code WHERE user_id = ?1) AS recovery`).bind(userId).first<{ confirmed: number | null; recovery: number }>();
  return { twoStep: row?.confirmed === null || row?.confirmed === undefined ? 'off' : row.confirmed ? 'on' : 'pending', recoveryLeft: row?.recovery ?? 0 };
}

/**
 * Checks an app code, or uses up a recovery code, for someone with two-step verification on. An app code works once:
 * accepting it moves `last_step` forward in the same statement, so two simultaneous uses cannot both pass. Five wrong
 * codes in a row lock the step for 15 minutes.
 */
export async function checkSecondFactor(db: D1Database, secret: string, userId: string, input: string): Promise<'ok' | 'invalid' | 'locked' | 'off'> {
  const row = await factor(db, userId);
  if (!row?.confirmed) return 'off';
  if (row.locked) return 'locked';
  const code = input.replace(/\s/g, '');
  let ok = false;
  if (/^\d{6}$/.test(code)) {
    const step = await matchStep(await symmetricDecrypt({ key: secret, data: row.secret }), code, row.last_step);
    ok = step !== undefined && !!(await db.prepare('UPDATE totp_factor SET last_step = ?1, failures = 0 WHERE user_id = ?2 AND (last_step IS NULL OR last_step < ?1)')
      .bind(step, userId).run()).meta.changes;
  } else {
    const recovery = normalizeRecoveryCode(input);
    ok = !!recovery && !!(await db.prepare('DELETE FROM recovery_code WHERE user_id = ? AND digest = ?').bind(userId, await recoveryDigest(secret, recovery)).run()).meta.changes;
    if (ok) await db.prepare('UPDATE totp_factor SET failures = 0 WHERE user_id = ?').bind(userId).run();
  }
  if (ok) return 'ok';
  await db.prepare(`UPDATE totp_factor SET locked_until = CASE WHEN failures + 1 >= ?1 THEN unixepoch() + ?2 ELSE locked_until END,
    failures = CASE WHEN failures + 1 >= ?1 THEN 0 ELSE failures + 1 END WHERE user_id = ?3`).bind(MAX_FAILURES, LOCK_SECONDS, userId).run();
  return 'invalid';
}

/** A new secret to scan. It replaces an unfinished one, never a confirmed one. */
export async function startTwoStep(db: D1Database, secret: string, userId: string, email: string): Promise<{ secret: string; uri: string } | undefined> {
  const totp = newTotpSecret();
  const saved = await db.prepare(`INSERT INTO totp_factor (user_id, secret) VALUES (?, ?)
    ON CONFLICT (user_id) DO UPDATE SET secret = excluded.secret, last_step = NULL, failures = 0, locked_until = NULL WHERE confirmed_at IS NULL`)
    .bind(userId, await symmetricEncrypt({ key: secret, data: totp })).run();
  return saved.meta.changes ? { secret: totp, uri: otpauthUri(totp, email) } : undefined;
}

async function replaceRecoveryCodes(db: D1Database, secret: string, userId: string, first?: D1PreparedStatement): Promise<string[] | undefined> {
  const codes = newRecoveryCodes();
  const digests = await Promise.all(codes.map(code => recoveryDigest(secret, code)));
  const results = await db.batch([
    ...(first ? [first] : []),
    db.prepare('DELETE FROM recovery_code WHERE user_id = ? AND EXISTS (SELECT 1 FROM totp_factor WHERE user_id = ? AND confirmed_at IS NOT NULL)').bind(userId, userId),
    ...digests.map(digest => db.prepare('INSERT INTO recovery_code (user_id, digest) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM totp_factor WHERE user_id = ? AND confirmed_at IS NOT NULL)').bind(userId, digest, userId))
  ]);
  return results.at(-1)?.meta.changes ? codes : undefined;
}

/** The first correct code turns two-step verification on and returns ten recovery codes, shown once. */
export async function confirmTwoStep(db: D1Database, secret: string, userId: string, code: string): Promise<string[] | undefined> {
  const row = await factor(db, userId);
  if (!row || row.confirmed) return undefined;
  const step = await matchStep(await symmetricDecrypt({ key: secret, data: row.secret }), code.replace(/\s/g, ''), null);
  if (step === undefined) return undefined;
  return replaceRecoveryCodes(db, secret, userId,
    db.prepare('UPDATE totp_factor SET confirmed_at = unixepoch(), last_step = ? WHERE user_id = ? AND confirmed_at IS NULL').bind(step, userId));
}

export const renewRecoveryCodes = (db: D1Database, secret: string, userId: string) => replaceRecoveryCodes(db, secret, userId);

export async function turnOffTwoStep(db: D1Database, userId: string): Promise<boolean> {
  const [, removed] = await db.batch([
    db.prepare('DELETE FROM recovery_code WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM totp_factor WHERE user_id = ?').bind(userId)
  ]);
  return !!removed.meta.changes;
}

/** Marks a successful sign-in reply whose new session still owes the second step (trigger `session_second_factor`). */
export async function markSecondStep(db: D1Database, response: Response): Promise<{ response: Response; due: boolean }> {
  const token = response.ok ? response.headers.get('set-auth-token') : null;
  if (!token) return { response, due: false };
  const row = await db.prepare('SELECT second_factor_due FROM session WHERE token = ?').bind(token.split('.')[0]).first<{ second_factor_due: number | null }>();
  if (!row?.second_factor_due) return { response, due: false };
  const copy = new Response(response.body, response);
  copy.headers.set(SECOND_STEP_HEADER, 'required');
  return { response: copy, due: true };
}

/**
 * POST `/auth/second-factor` `{ code }` with the new session's token: an app code or a recovery code completes the
 * sign-in. Only a session that owes the step, is unbound and is under ten minutes old can use it.
 */
export async function secondStep(request: Request, env: Env, ctx: ExecutionContext, auth: ReturnType<typeof createAuth>): Promise<Response> {
  if (request.method !== 'POST') return denied('Not allowed', 405);
  const token = request.headers.get('Authorization')?.match(/^Bearer ([^\s,]+)$/)?.[1];
  const session = token ? await auth.api.getSession({ headers: new Headers({ Authorization: 'Bearer ' + token }) }) : null;
  const pending = session && await env.DB.prepare(`SELECT 1 FROM session WHERE id = ? AND second_factor_due = 1 AND site_slug IS NULL
    AND julianday(createdAt) >= julianday('now', '-10 minutes')`).bind(session.session.id).first();
  if (!session || !pending) return denied('Sign in required', 401);
  let code: unknown;
  try { code = (await request.json() as { code?: unknown } | null)?.code; } catch { return denied('Invalid request', 400); }
  if (typeof code !== 'string' || code.length > 32) return denied('Invalid or expired code', 400);
  const result = await checkSecondFactor(env.DB, env.BETTER_AUTH_SECRET, session.user.id, code);
  if (result === 'locked') return denied('Try later', 429);
  if (result !== 'ok') return denied('Invalid or expired code', 400);
  await env.DB.prepare('UPDATE session SET second_factor_due = NULL WHERE id = ?').bind(session.session.id).run();
  ctx.waitUntil(confirmInvitations(env, session.user.id));
  return json({ success: true });
}
