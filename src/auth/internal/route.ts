import type { Env } from '../../env.ts';
import { confirmSignOut, denied, json, sameCodeFailure } from '../../responses.ts';
import { ACCOUNT_SCOPE, confirmInvitations, hasAnySite, isMember, sessionSite, sitesFor, validSlug } from '../../sites/index.ts';
import { ACCOUNT_PATHS, account } from './account.ts';
import { AUTH_BASE_PATH, codeDelivery, createAuth } from './auth.ts';
import { claimBudget } from '../../budget/index.ts';
import { CODE_BUDGET, PASSWORD_BUDGET, atLeast } from './code-requests.ts';
import { PASSKEY_PATHS, passkeyRoute } from './passkeys.ts';
import { PASSWORD_MAX } from './password.ts';
import { markSecondStep, secondStep } from './second-factor.ts';
import { security } from './security.ts';
import { smsEnabled, smsSignInRoute } from './sms.ts';
import { TURNSTILE_ACTIONS, verifyRequestTurnstile } from './turnstile.ts';
import type { SessionMember } from './types.ts';

export type AuthFactory = () => ReturnType<typeof createAuth>;

/** Lazily constructs a per-request Better Auth instance bound to the request origin and D1 database. */
export function buildRequestAuth(request: Request, url: URL, env: Env, ctx: ExecutionContext): AuthFactory {
  let cached: ReturnType<typeof createAuth> | undefined;
  return () => cached ??= createAuth({
    database: env.DB,
    origin: url.origin,
    secret: env.BETTER_AUTH_SECRET,
    sendCode: codeDelivery(request, env, ctx),
    smsDb: env.DB
  });
}

/** Resolves the signed-in Member and current Site binding from the Authorization bearer token. */
export async function resolveSessionMember(request: Request, env: Env, getAuth: AuthFactory): Promise<SessionMember | undefined> {
  const token = request.headers.get('Authorization')?.match(/^(?:token|Bearer) ([^\s,]+)$/)?.[1];
  if (!token) return undefined;
  const session = await getAuth().api.getSession({ headers: new Headers({ Authorization: `Bearer ${token}` }) });
  const binding = session ? await sessionSite(env.DB, session.session.id) : undefined;
  return binding ? { id: session!.user.id, name: session!.user.name, email: session!.user.email, sessionId: session!.session.id, siteSlug: binding.site_slug } : undefined;
}

/** Sessions travel only as bearer tokens: a leftover cookie must never stand in for a cleared token. */
async function withoutCookie(request: Request): Promise<Request> {
  if (!request.headers.has('Cookie')) return request;
  const headers = new Headers(request.headers); headers.delete('Cookie');
  // Rebuilt rather than copied: some runtimes keep the original headers when the replacement set is empty.
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
  return new Request(request.url, { method: request.method, headers, body });
}

function withoutSetCookie(response: Response): Response {
  if (!response.headers.has('Set-Cookie')) return response;
  const headers = new Headers(response.headers); headers.delete('Set-Cookie');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function authApiRoute(
  request: Request,
  url: URL,
  env: Env,
  ctx: ExecutionContext,
  resolveMember: () => Promise<SessionMember | undefined>,
  getAuth: AuthFactory,
  trustedLookup: boolean,
  codeFloorMs: number
): Promise<Response> {
  const subPath = url.pathname.slice(AUTH_BASE_PATH.length);
  request = await withoutCookie(request);
  let verifiedMember: { id: string; email: string; siteSlug: string } | undefined, signedIn: SessionMember | undefined;
  if (request.headers.has('Authorization') && subPath !== '/get-session' && subPath !== '/sign-out') {
    const member = signedIn = await resolveMember();
    if (!member) return denied('Sign in required', 401);
    if (!member.siteSlug) return denied('Not allowed', 403);
    if (trustedLookup) verifiedMember = { id: member.id, email: member.email, siteSlug: member.siteSlug };
  }
  if (PASSKEY_PATHS.has(subPath)) return passkeyRoute(request, subPath, env, ctx, getAuth(), signedIn);
  if (subPath === '/get-session' && request.headers.has('Authorization') && !await resolveMember()) return denied('Sign in required', 401);
  if (subPath === '/sign-out') return confirmSignOut(await getAuth().handler(request.clone() as Request), !!await resolveMember());
  if (ACCOUNT_PATHS.includes(subPath)) return account(request, env, ctx, getAuth(), verifiedMember);
  if (subPath === '/email-otp/send-verification-otp') {
    let body: { type?: string; email?: unknown } | null;
    try { body = await request.clone().json() as { type?: string; email?: unknown } | null; } catch { return denied('Invalid request', 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return denied('Invalid request', 400);
    if (body.type === 'email-verification') return account(request, env, ctx, getAuth(), verifiedMember);
    if (body.type !== 'sign-in') return denied('Not allowed', 403);
    // Same reply, same minimum time and same budget for every address, known or not.
    const started = Date.now();
    if (!await verifyRequestTurnstile(request, url, env, TURNSTILE_ACTIONS.emailCode)) {
      return atLeast(started, denied('Verification failed', 403), codeFloorMs);
    }
    const claim = typeof body.email === 'string' ? await claimBudget(env, CODE_BUDGET, body.email) : undefined;
    if (typeof body.email === 'string' && !claim) return atLeast(started, json({ success: true }), codeFloorMs);
    const response = await getAuth().handler(request);
    // Refusals by the IP limit or validation give the claim back, so they cost the address nothing.
    if (claim && !response.ok) await claim.release();
    return atLeast(started, response, codeFloorMs);
  }
  if (subPath === '/sign-in/email-otp' || subPath === '/sign-in/email') {
    const started = Date.now();
    let response: Response;
    if (subPath === '/sign-in/email') {
      if (!await verifyRequestTurnstile(request, url, env, TURNSTILE_ACTIONS.password)) {
        return atLeast(started, denied('Verification failed', 403), codeFloorMs);
      }
      // A password sign-in reads the same for every refusal, takes as long, and has its own per-address budget.
      const refused = () => atLeast(started, denied('Invalid email or password', 400), codeFloorMs);
      let body: { email?: unknown; password?: unknown } | null;
      try { body = await request.clone().json() as typeof body; } catch { return refused(); }
      const email = body?.email, password = body?.password;
      if (typeof email !== 'string' || typeof password !== 'string' || !password || password.length > PASSWORD_MAX || email.length > 254) return refused();
      const claim = await claimBudget(env, PASSWORD_BUDGET, email);
      if (!claim) return refused();
      const headers = new Headers(request.headers); headers.delete('Content-Length');
      // Only the two fields: no callback URL or remember-me choice reaches the library.
      response = await getAuth().handler(new Request(request.url, { method: 'POST', headers, body: JSON.stringify({ email, password }) }));
      if (response.status === 429) { await claim.release(); return atLeast(started, response, codeFloorMs); }
      if (!response.ok) {
        if (response.status >= 500) console.error('Password sign-in failed', response.status);
        return refused();
      }
    } else response = sameCodeFailure(await getAuth().handler(request));
    // Two-step verification: the session exists but works nowhere until /auth/second-factor accepts a code.
    const marked = await markSecondStep(env.DB, response);
    const token = marked.response.ok ? marked.response.headers.get('set-auth-token') : null;
    if (token && !marked.due) {
      const payload = await marked.response.clone().json().catch(() => null) as { user?: { id?: string } } | null;
      const userId = typeof payload?.user?.id === 'string' ? payload.user.id : (await getAuth().api.getSession({ headers: new Headers({ Authorization: `Bearer ${token}` }) }))?.user.id;
      if (userId) ctx.waitUntil(confirmInvitations(env, userId));
    }
    return atLeast(started, marked.response, codeFloorMs);
  }
  return subPath === '/get-session' ? getAuth().handler(request) : denied('Not allowed', 403);
}

export interface AuthRouteOptions {
  resolveMember: () => Promise<SessionMember | undefined>;
  getAuth: AuthFactory;
  trustedLookup: boolean;
  codeFloorMs: number;
}

/** Routes `/auth/*` API endpoints (Better Auth gate, bind, SMS, second-factor, security, sites). */
export async function routeAuth(
  request: Request,
  url: URL,
  env: Env,
  ctx: ExecutionContext,
  options: AuthRouteOptions
): Promise<Response | undefined> {
  const { resolveMember, getAuth, trustedLookup, codeFloorMs } = options;
  const path = url.pathname;
  // Only `/auth/api/*` requests are rebuilt without cookies: reading another route's body here would empty it.
  if (path.startsWith(`${AUTH_BASE_PATH}/`)) {
    return withoutSetCookie(await authApiRoute(request, url, env, ctx, resolveMember, getAuth, trustedLookup, codeFloorMs));
  }
  if (path === '/auth/bind') {
    const member = await resolveMember();
    if (!member) return denied('Sign in required', 401);
    if (request.method !== 'POST') return denied('Not allowed', 405);
    let body: { slug?: unknown; scope?: unknown } | null;
    try { body = await request.json() as { slug?: unknown; scope?: unknown } | null; } catch { return denied('Invalid request', 400); }
    let target: string;
    if (body?.scope === 'account' && body.slug === undefined) {
      if (!await hasAnySite(env.DB, member.id)) return denied('Not allowed', 403);
      target = ACCOUNT_SCOPE;
    } else if (typeof body?.slug === 'string' && validSlug(body.slug) && body.scope === undefined && await isMember(env.DB, body.slug, member.id)) {
      target = body.slug;
    } else return denied('Not allowed', 403);
    if (member.siteSlug) return member.siteSlug === target ? json({ success: true }) : denied('Not allowed', 403);
    if (!member.sessionId) return denied('Not allowed', 403);
    await env.DB.prepare('UPDATE session SET site_slug = ? WHERE id = ? AND site_slug IS NULL').bind(target, member.sessionId).run();
    return (await sessionSite(env.DB, member.sessionId))?.site_slug === target ? json({ success: true }) : denied('Not allowed', 403);
  }
  if (path === '/auth/sms/send' || path === '/auth/sms/sign-in') return smsSignInRoute(request, url, env, ctx, getAuth, codeFloorMs);
  if (path === '/auth/second-factor') return secondStep(request, env, ctx, getAuth());
  if (path === '/auth/security' || path.startsWith('/auth/security/')) {
    const suffix = path.slice('/auth/security'.length);
    // Removing a saved number always works; adding one needs SMS on.
    if ((suffix === '/phone/confirm' || (suffix === '/phone' && request.method !== 'DELETE')) && !smsEnabled(env)) return denied('Not found', 404);
    const member = await resolveMember();
    if (!member) return denied('Sign in required', 401);
    if (!member.siteSlug || !member.sessionId) return denied('Not allowed', 403);
    return security(request, env, ctx, getAuth(), { id: member.id, email: member.email, sessionId: member.sessionId, siteSlug: member.siteSlug }, suffix);
  }
  if (path === '/auth/sites') {
    if (request.method !== 'GET') return denied('Not allowed', 405);
    const member = await resolveMember();
    return member ? json((await sitesFor(env.DB, member.id)).filter(site => !member.siteSlug || member.siteSlug === ACCOUNT_SCOPE || site.slug === member.siteSlug)) : denied('Sign in required', 401);
  }
  return undefined;
}
