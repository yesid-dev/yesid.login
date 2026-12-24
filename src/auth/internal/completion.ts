import type { Env } from '../../env.ts';
import { json } from '../../responses.ts';
import { confirmInvitations } from '../../sites/index.ts';

/** Tells the sign-in page that the new session still owes its second step. */
const SECOND_STEP_HEADER = 'X-Login-Second-Factor';

/** The reply that hands a new session's signed token to the browser, for methods whose library reply says too much. */
export function signedInReply(token: string): Response {
  const reply = json({ success: true });
  reply.headers.set('set-auth-token', token);
  return reply;
}

/** The second step is passed, so the sign-in is complete: Owners hear once of the invitations it accepted. */
export async function passSecondStep(env: Env, ctx: ExecutionContext, session: { id: string; userId: string }): Promise<void> {
  await env.DB.prepare('UPDATE session SET second_factor_due = NULL WHERE id = ?').bind(session.id).run();
  ctx.waitUntil(confirmInvitations(env, session.userId));
}

/**
 * Finishes a sign-in, whichever method proved who the person is. The reply carries the new session's token, and the
 * database already marked the session if it owes a second step (trigger `session_second_factor`): then the reply says
 * so and nothing else happens until `/auth/second-factor`. A passkey is two factors by itself, so it owes none.
 */
export async function completeSignIn(env: Env, ctx: ExecutionContext, reply: Response, { twoFactors = false } = {}): Promise<Response> {
  const signed = reply.ok ? reply.headers.get('set-auth-token') : null;
  if (!signed) return reply;
  // The browser holds `<token>.<signature>`; the session table keeps the token alone.
  const session = await env.DB.prepare('SELECT id, "userId" AS userId, second_factor_due AS due FROM session WHERE token = ?')
    .bind(signed.split('.')[0]).first<{ id: string; userId: string; due: number | null }>();
  if (!session) return reply;
  if (session.due && !twoFactors) {
    const copy = new Response(reply.body, reply);
    copy.headers.set(SECOND_STEP_HEADER, 'required');
    return copy;
  }
  if (session.due) await passSecondStep(env, ctx, session);
  else ctx.waitUntil(confirmInvitations(env, session.userId));
  return reply;
}
