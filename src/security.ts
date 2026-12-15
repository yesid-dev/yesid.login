import type { createAuth } from './auth.ts';
import type { Env } from './env.ts';
import { denied, json, sameCodeFailure } from './responses.ts';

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
 * - POST `/auth/security/confirm` `{ code }`: consumes a code sent to the current address by
 *   `/auth/api/email-otp/send-verification-otp` (`X-Login-Purpose: security`) and opens a ten-minute window.
 * - DELETE `/auth/security/passkeys/<id>`: removes one of the person's passkeys, inside that window.
 */
export async function security(request: Request, env: Env, auth: ReturnType<typeof createAuth>, member: SecurityMember, suffix: string): Promise<Response> {
  if (suffix === '') {
    if (request.method !== 'GET') return denied('Not allowed', 405);
    const [passkeys, window] = await Promise.all([
      env.DB.prepare('SELECT id, name, "createdAt" AS createdAt, "backedUp" AS backedUp FROM passkey WHERE "userId" = ? ORDER BY "createdAt", id').bind(member.id).all(),
      env.DB.prepare('SELECT max(0, coalesce(elevated_until, 0) - unixepoch()) AS seconds FROM session WHERE id = ?').bind(member.sessionId).first<{ seconds: number }>()
    ]);
    return json({ email: member.email, confirmedFor: window?.seconds ?? 0, passkeys: passkeys.results.map(row => ({ ...row, backedUp: !!row.backedUp })) });
  }
  if (suffix === '/confirm') {
    if (request.method !== 'POST') return denied('Not allowed', 405);
    let code: unknown;
    try { code = (await request.json() as { code?: unknown } | null)?.code; } catch { return denied('Invalid request', 400); }
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return denied('Invalid or expired code', 400);
    // The address comes from the session, never from the request: only the person's own mailbox can confirm. Only the
    // client address passes on, for the per-IP limit: no cookie or token reaches the library on this internal call.
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const ip = request.headers.get('cf-connecting-ip');
    if (ip) headers.set('cf-connecting-ip', ip);
    const response = await auth.handler(new Request(new URL('/auth/api/email-otp/verify-email', request.url), {
      method: 'POST', headers, body: JSON.stringify({ email: member.email, otp: code })
    }));
    if (!response.ok) return sameCodeFailure(response);
    await env.DB.prepare('UPDATE session SET elevated_until = unixepoch() + ? WHERE id = ?').bind(ELEVATION_SECONDS, member.sessionId).run();
    return json({ success: true, confirmedFor: ELEVATION_SECONDS });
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
