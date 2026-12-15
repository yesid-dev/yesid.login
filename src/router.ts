import { ANALYTICS_ENDPOINT, relayAnalytics } from './analytics.ts';
import { buildRequestAuth, resolveSessionMember, routeAuth, smsEnabled, turnstileSiteKey, type SessionLookup } from './auth/index.ts';
import type { Env } from './env.ts';
import { LOGIN_HEADERS, homeHtml, loginHeaders, publicHtml } from './pages/index.ts';
import { denied, page } from './responses.ts';
import { mcpRoute } from './mcp/index.ts';
import { siteRoute } from './sites/index.ts';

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

export async function routeRequest(
  request: Request,
  url: URL,
  env: Env,
  ctx: ExecutionContext,
  lookup: SessionLookup | undefined,
  codeFloorMs: number
): Promise<Response> {
  const getAuth = buildRequestAuth(request, url, env, ctx);
  const resolveMember = () => lookup ? lookup(request, env, ctx) : resolveSessionMember(request, env, getAuth);

  const authResponse = await routeAuth(request, url, env, ctx, { resolveMember, getAuth, trustedLookup: !lookup, codeFloorMs });
  if (authResponse) return authResponse;
  const mcpResponse = await mcpRoute(request, url, env, ctx, resolveMember);
  if (mcpResponse) return mcpResponse;

  const path = url.pathname, lang = url.searchParams.get('lang');
  if (path === '/legal/privacy' || path === '/legal/terms') return page(publicHtml(path === '/legal/privacy' ? 'privacy' : 'terms', lang), 'text/html; charset=utf-8', LOGIN_HEADERS);
  if (path === ANALYTICS_ENDPOINT) return relayAnalytics(request);
  // The first published addresses, in case they were shared.
  if (path === '/privacy' || path === '/terms') return Response.redirect(`${url.origin}/legal${path}${url.search}`, 301);
  if (path === '/auth/popup' || path === '/') {
    const turnstile = turnstileSiteKey(env);
    return page(homeHtml(lang, false, smsEnabled(env), turnstile), 'text/html; charset=utf-8', loginHeaders(Boolean(turnstile)));
  }
  if (path === '/account') {
    // The browser must load a public shell to supply its localStorage bearer.
    // The SMS flag lets the Phone card hold its place before the sign-in methods load.
    if (!request.headers.has('Authorization')) return page(homeHtml(lang, false, smsEnabled(env)), 'text/html; charset=utf-8', LOGIN_HEADERS);
    const member = await resolveMember();
    return !member ? denied('Sign in required', 401) : member.siteSlug ? page(homeHtml(lang, false, smsEnabled(env)), 'text/html; charset=utf-8', LOGIN_HEADERS) : denied('Not allowed', 403);
  }
  if (path === '/admin' || path === '/admin/') return Response.redirect(`${url.origin}/`, 302);
  if (path.startsWith('/editor/') || path.startsWith('/login/') || path === '/favicon.ico') return env.ASSETS.fetch(request);

  const siteResponse = await siteRoute(request, url, env, ctx, resolveMember);
  return siteResponse ?? notFound(request, url);
}
