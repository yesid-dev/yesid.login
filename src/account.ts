import { z } from 'zod';
import { deliverMail } from './alerts.ts';
import type { createAuth } from './auth.ts';
import type { Env } from './env.ts';
import { emailChangedEmail, emailLanguage } from './email.ts';
import { denied, json, sameCodeFailure } from './responses.ts';
import { sessionSite } from './sites.ts';

export const ACCOUNT_PATHS = ['/email-otp/request-email-change', '/email-otp/change-email'];
export interface VerifiedAccountMember { id: string; email: string; siteSlug: string }

/** Better Auth owns verification and binds the code to the signed-in Member and destination. */
export async function account(request: Request, env: Env, ctx: ExecutionContext, auth: ReturnType<typeof createAuth>, verified?: VerifiedAccountMember): Promise<Response> {
  let member = verified;
  if (!member) {
    const session = await auth.api.getSession({ headers: request.headers });
    const binding = session ? await sessionSite(env.DB, session.session.id) : undefined;
    if (!binding) return denied('Sign in required', 401);
    if (!binding.site_slug) return denied('Not allowed', 403);
    member = { id: session!.user.id, email: session!.user.email, siteSlug: binding.site_slug };
  }
  if (request.method !== 'POST') return denied('Not allowed', 405);
  let body: unknown;
  try { body = await request.clone().json(); } catch { return denied('Invalid email', 400); }
  const pathname = new URL(request.url).pathname, current = pathname.endsWith('/send-verification-otp');
  if (!current && !z.object({ newEmail: z.email() }).safeParse(body).success) return denied('Invalid email', 400);
  if (current || pathname.endsWith('/request-email-change')) {
    const budget = await env.DB.prepare(`INSERT INTO email_change_budget (user_id,started_at)
      SELECT ?,unixepoch() WHERE (SELECT count(*) FROM email_change_budget WHERE user_id = ? AND started_at > unixepoch()-3600) < 5 RETURNING id`)
      .bind(member.id, member.id).first();
    if (!budget) return denied('Try later', 429);
  }
  if (current) request = new Request(request.url, { method: 'POST', headers: new Headers(request.headers), body: JSON.stringify({ email: member.email, type: 'email-verification' }) });
  const response = await auth.handler(request);
  if (current || pathname.endsWith('/request-email-change')) return response.ok ? json({ success: true }) : sameCodeFailure(response);
  if (!response.ok) return sameCodeFailure(response);
  ctx.waitUntil(deliverMail(env, { to: member.email, ...emailChangedEmail(emailLanguage(request.headers.get('X-Login-Language'))) }, { label: 'Email change notification', alertKind: 'old-address-notice' }));
  return response;
}
