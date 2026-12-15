import { scheduled } from './retention.ts';
import { SECURITY_HEADERS, LOGIN_HEADERS, EDITOR_HEADERS, loginHeaders, homeHtml, editorHtml, publicHtml } from './pages.ts';
import { createAuth, codeDelivery, AUTH_BASE_PATH } from './auth.ts';
import { account, ACCOUNT_PATHS } from './account.ts';
import { confirmInvitations, retryNotices } from './invitations.ts';
import type { Member } from './github.ts';
import type { Env } from './env.ts';
import { findSite, isMember, sessionSite, sitesFor, validSlug } from './sites.ts';
import { handleRest, handleGraphql } from './relay.ts';
import { siteConfig } from './config.ts';
import { confirmSignOut, page, denied, json, sameCodeFailure } from './responses.ts';
import { canManage, people } from './people.ts';
import { atLeast, claimCode, CODE_FLOOR_MS, PASSWORD_BUDGET } from './code-requests.ts';
import { ANALYTICS_ENDPOINT, relayAnalytics } from './analytics.ts';
import { PASSKEY_PATHS, passkeyRoute } from './passkeys.ts';
import { security } from './security.ts';
import { markSecondStep, secondStep } from './second-factor.ts';
import { PASSWORD_MAX } from './password.ts';
import { smsEnabled, smsSignInRoute } from './sms.ts';
import { TURNSTILE_ACTIONS, turnstileSiteKey, verifyRequestTurnstile } from './turnstile.ts';

type SessionMember = Member & { sessionId?: string; siteSlug?: string | null };
type SessionLookup = (request: Request, env: Env, ctx: ExecutionContext) => Promise<SessionMember | undefined>;
type AuthFactory = () => ReturnType<typeof createAuth>;

async function lookupMember(request: Request, env: Env, getAuth: AuthFactory): Promise<SessionMember | undefined> {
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

async function authRoute(request: Request, url: URL, env: Env, ctx: ExecutionContext, resolveMember: () => Promise<SessionMember | undefined>, getAuth: AuthFactory, trustedLookup: boolean, codeFloorMs: number): Promise<Response | undefined> {
  // Only auth requests are rebuilt: reading any other request's body here would leave it empty for its own route.
  if (!url.pathname.startsWith(`${AUTH_BASE_PATH}/`)) return undefined;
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
    const claim = typeof body.email === 'string' ? await claimCode(env.DB, env.BETTER_AUTH_SECRET, body.email) : undefined;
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
      const claim = await claimCode(env.DB, env.BETTER_AUTH_SECRET, email, PASSWORD_BUDGET);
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

async function route(request: Request, url: URL, env: Env, ctx: ExecutionContext, lookup: SessionLookup | undefined, codeFloorMs: number): Promise<Response> {
  let cachedAuth: ReturnType<typeof createAuth> | undefined;
  const getAuth: AuthFactory = () => cachedAuth ??= createAuth({ database: env.DB, origin: url.origin, secret: env.BETTER_AUTH_SECRET, sendCode: codeDelivery(request, env, ctx), smsDb: env.DB });
  const resolveMember = () => lookup ? lookup(request, env, ctx) : lookupMember(request, env, getAuth);
  const authResponse = await authRoute(request, url, env, ctx, resolveMember, getAuth, !lookup, codeFloorMs);
  if (authResponse) return withoutSetCookie(authResponse);

  const path = url.pathname, lang = url.searchParams.get('lang'), sms = smsEnabled(env), turnstile = turnstileSiteKey(env);
  if (path === '/legal/privacy' || path === '/legal/terms') return page(publicHtml(path === '/legal/privacy' ? 'privacy' : 'terms', lang), 'text/html; charset=utf-8', LOGIN_HEADERS);
  if (path === ANALYTICS_ENDPOINT) return relayAnalytics(request);
  // The first published addresses, in case they were shared.
  if (path === '/privacy' || path === '/terms') return Response.redirect(`${url.origin}/legal${path}${url.search}`, 301);
  if (path === '/auth/popup' || path === '/') return page(homeHtml(lang, false, sms, turnstile), 'text/html; charset=utf-8', loginHeaders(Boolean(turnstile)));
  if (path === '/account') {
    // The browser must load a public shell to supply its localStorage bearer.
    if (!request.headers.has('Authorization')) return page(homeHtml(lang), 'text/html; charset=utf-8', LOGIN_HEADERS);
    const member = await resolveMember();
    return !member ? denied('Sign in required', 401) : member.siteSlug ? page(homeHtml(lang), 'text/html; charset=utf-8', LOGIN_HEADERS) : denied('Not allowed', 403);
  }
  if (path === '/admin' || path === '/admin/') return Response.redirect(`${url.origin}/`, 302);
  if (path.startsWith('/editor/') || path.startsWith('/login/') || path === '/favicon.ico') return env.ASSETS.fetch(request);
  if (path === '/auth/bind') {
    const member = await resolveMember();
    if (!member) return denied('Sign in required', 401);
    if (request.method !== 'POST') return denied('Not allowed', 405);
    let slug: unknown;
    try { slug = (await request.json() as { slug?: unknown })?.slug; } catch { return denied('Invalid request', 400); }
    if (typeof slug !== 'string' || !validSlug(slug) || !await isMember(env.DB, slug, member.id)) return denied('Not allowed', 403);
    if (member.siteSlug) return member.siteSlug === slug ? json({ success: true }) : denied('Not allowed', 403);
    if (!member.sessionId) return denied('Not allowed', 403);
    await env.DB.prepare('UPDATE session SET site_slug = ? WHERE id = ? AND site_slug IS NULL').bind(slug, member.sessionId).run();
    return (await sessionSite(env.DB, member.sessionId))?.site_slug === slug ? json({ success: true }) : denied('Not allowed', 403);
  }
  if (path === '/auth/sms/send' || path === '/auth/sms/sign-in') return smsSignInRoute(request, url, env, ctx, getAuth, codeFloorMs);
  if (path === '/auth/second-factor') return secondStep(request, env, ctx, getAuth());
  if (path === '/auth/security' || path.startsWith('/auth/security/')) {
    const suffix = path.slice('/auth/security'.length);
    // Removing a saved number always works; adding one needs SMS on.
    if ((suffix === '/phone/confirm' || (suffix === '/phone' && request.method !== 'DELETE')) && !sms) return denied('Not found', 404);
    const member = await resolveMember();
    if (!member) return denied('Sign in required', 401);
    if (!member.siteSlug || !member.sessionId) return denied('Not allowed', 403);
    return security(request, env, ctx, getAuth(), { id: member.id, email: member.email, sessionId: member.sessionId, siteSlug: member.siteSlug }, suffix);
  }
  if (path === '/auth/sites') {
    if (request.method !== 'GET') return denied('Not allowed', 405);
    const member = await resolveMember();
    return member ? json((await sitesFor(env.DB, member.id)).filter(site => !member.siteSlug || site.slug === member.siteSlug)) : denied('Sign in required', 401);
  }
  const [, slug, ...parts] = path.split('/');
  const site = validSlug(slug) ? await findSite(env.DB, slug) : undefined;
  if (!site) return notFound(request, url);
  const suffix = '/' + parts.join('/');
  if (parts.length === 0) return Response.redirect(`${url.origin}/${slug}/`, 302);
  if (suffix === '/') return page(editorHtml(slug), 'text/html; charset=utf-8', EDITOR_HEADERS);
  if (suffix === '/people') return page(homeHtml(lang), 'text/html; charset=utf-8', LOGIN_HEADERS);
  if (suffix.startsWith('/people/')) {
    const member = await resolveMember();
    if (!member) return denied('Sign in required', 401);
    if (member.siteSlug !== slug || !await canManage(env.DB, slug, member.id)) return denied('Not allowed', 403);
    if (request.method === 'GET') ctx.waitUntil(retryNotices(env, slug));
    return people(request, env, site, member.id, suffix, ctx);
  }
  if (suffix !== '/config.yml' && suffix !== '/api/graphql' && !suffix.startsWith('/api/v3/')) return notFound(request, url);
  const member = await resolveMember();
  if (!member) return denied('Sign in required', 401);
  if (member.siteSlug !== slug) return denied('Not allowed', 403);
  if (!await isMember(env.DB, slug, member.id)) return denied('Not a member', 403);
  if (suffix === '/config.yml') return request.method === 'GET' ? siteConfig(request, env, site, await caches.open('site-config')) : denied('Not allowed', 405);
  if (suffix === '/api/graphql') return handleGraphql(request, env, ctx, member, site);
  const scoped = new URL(url); scoped.pathname = suffix;
  return handleRest(request, scoped, env, ctx, member, site);
}

/** True only when the client lists text/html with a quality above zero. */
const acceptsHtml = (accept: string | null) => (accept ?? '').split(',').some(range => {
  const [type, ...params] = range.split(';').map(part => part.trim().toLowerCase());
  const quality = params.find(param => param.startsWith('q='))?.slice(2);
  return type === 'text/html' && (quality === undefined || Number(quality) > 0);
});

function notFound(request: Request, url: URL): Response {
  const api = /\/(?:api|auth)(?:\/|$)|\/people\/|\/config\.yml$/.test(url.pathname);
  return api || !acceptsHtml(request.headers.get('Accept'))
    ? denied('Not found', 404)
    : new Response(publicHtml('not-found', url.searchParams.get('lang')), { status: 404, headers: { ...LOGIN_HEADERS, 'Content-Type': 'text/html; charset=utf-8' } });
}

const PRODUCTION_HOST = 'login.yesid.dev';
/** Decided by the address, not a setting: staging and local copies ask crawlers to keep out. */
function indexing(url: URL, response: Response): Response {
  if (url.hostname === PRODUCTION_HOST) return response;
  const copy = new Response(response.body, response); copy.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return copy;
}

/** Dependency injection for tests, with no environment-controlled bypass. */
export const createHandler = (lookup?: SessionLookup, options?: { codeFloorMs?: number }) => {
  const floor = options?.codeFloorMs ?? CODE_FLOOR_MS;
  return async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
    const url = new URL(request.url);
    let response: Response;
    try {
      if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        const httpsUrl = new URL(url); httpsUrl.protocol = 'https:';
        response = request.method === 'GET' || request.method === 'HEAD' ? Response.redirect(httpsUrl.href, 301) : denied('HTTPS required', 403);
      } else response = await route(request, url, env, ctx, lookup, floor);
    } catch (error) {
      // Only the error's kind: a message can carry an address or a path.
      console.error('Request failed', error instanceof Error ? error.name : 'unknown');
      response = denied('Service temporarily unavailable', 502);
    }
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (name === 'Strict-Transport-Security' || name === 'Permissions-Policy' || !copy.headers.has(name)) copy.headers.set(name, value);
    }
    return indexing(url, copy);
  };
};

export default { fetch: createHandler(), scheduled } satisfies ExportedHandler<Env>;
