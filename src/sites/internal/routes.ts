import type { Env } from '../../env.ts';
import { LOGIN_HEADERS, editorHeaders, editorHtml, homeHtml } from '../../pages/index.ts';
import { handleGraphql, handleRest, type Member } from '../../relay/index.ts';
import { denied, page } from '../../responses.ts';
import { handleTranslate, translateEnabled } from '../../translate/index.ts';
import { siteConfig } from './config.ts';
import { retryNotices } from './invitations.ts';
import { canManage, people } from './people.ts';
import { findSite, isMember, validSlug } from './sites.ts';

export interface SiteMember extends Member {
  sessionId?: string;
  siteSlug?: string | null;
}

/** Routes `/<slug>/*` for a known active Site; returns undefined so the caller renders 404. */
export async function siteRoute(
  request: Request,
  url: URL,
  env: Env,
  ctx: ExecutionContext,
  resolveMember: () => Promise<SiteMember | undefined>
): Promise<Response | undefined> {
  const [, slug, ...parts] = url.pathname.split('/');
  const site = validSlug(slug) ? await findSite(env.DB, slug) : undefined;
  if (!site) return undefined;
  const suffix = '/' + parts.join('/');
  if (parts.length === 0) return Response.redirect(`${url.origin}/${slug}/`, 302);
  if (suffix === '/') {
    const managedTranslate = translateEnabled(env);
    return page(editorHtml(slug, managedTranslate), 'text/html; charset=utf-8', editorHeaders(managedTranslate));
  }
  if (suffix === '/settings') {
    if (!request.headers.has('Authorization')) return page(homeHtml(url.searchParams.get('lang')), 'text/html; charset=utf-8', LOGIN_HEADERS);
    const member = await resolveMember();
    if (!member) return denied('Sign in required', 401);
    if (member.siteSlug !== slug || !await isMember(env.DB, slug, member.id)) return denied('Not allowed', 403);
    return page(homeHtml(url.searchParams.get('lang')), 'text/html; charset=utf-8', LOGIN_HEADERS);
  }
  if (suffix === '/people') return page(homeHtml(url.searchParams.get('lang')), 'text/html; charset=utf-8', LOGIN_HEADERS);
  if (suffix.startsWith('/people/')) {
    const member = await resolveMember();
    if (!member) return denied('Sign in required', 401);
    if (member.siteSlug !== slug || !await canManage(env.DB, slug, member.id)) return denied('Not allowed', 403);
    if (request.method === 'GET') ctx.waitUntil(retryNotices(env, slug));
    return people(request, env, site, member.id, suffix, ctx);
  }
  if (suffix !== '/config.yml' && suffix !== '/api/graphql' && suffix !== '/api/translate' && !suffix.startsWith('/api/v3/')) return undefined;
  const member = await resolveMember();
  if (!member) return denied('Sign in required', 401);
  if (member.siteSlug !== slug) return denied('Not allowed', 403);
  if (!await isMember(env.DB, slug, member.id)) return denied('Not a member', 403);
  if (suffix === '/config.yml') return request.method === 'GET' ? siteConfig(request, env, site, await caches.open('site-config')) : denied('Not allowed', 405);
  if (suffix === '/api/translate') return request.method === 'POST' ? handleTranslate(request, env, site) : denied('Not allowed', 405);
  if (suffix === '/api/graphql') return handleGraphql(request, env, ctx, member, site);
  const scoped = new URL(url); scoped.pathname = suffix;
  return handleRest(request, scoped, env, ctx, member, site);
}
