import { isMap, parseDocument } from 'yaml';
import type { Env } from '../../env.ts';
import type { ClientSite } from './sites.ts';
import { siteRepository, Unavailable } from '../../relay/index.ts';
import { denied } from '../../responses.ts';

const BRAND_TITLE = 'yesid.dev';
const BRAND_LOGO = { src: '/login/favicon-dark.svg', show_in_header: true } as const;

/**
 * What every Site's Editor shares: yesid.dev's name and logo, and only the features Login stands behind. The AI
 * Assistant and AI images would send content to a provider the privacy policy does not name, and a service worker
 * would keep signed-in pages in the browser.
 */
export function brandSiteConfig(raw: string, siteLabel?: string): string {
  try {
    const doc = parseDocument(raw);
    if (doc.errors.length || !isMap(doc.contents)) return raw;
    const label = siteLabel?.trim();
    doc.set('app_title', label ? `${label} | ${BRAND_TITLE}` : BRAND_TITLE);
    doc.set('logo', BRAND_LOGO);
    doc.delete('logo_url');
    doc.setIn(['editor', 'assistant'], false);
    doc.setIn(['media_libraries', 'image_creation'], false);
    doc.delete('service_worker');
    return String(doc);
  } catch {
    return raw;
  }
}

/** The shared copy stays inside this Worker. What leaves it is for one signed-in member only. */
const forMember = (stored: Response): Response => new Response(stored.body, {
  headers: { 'Content-Type': 'application/yaml; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
});

/** The Site's branded configuration, from a one-minute copy when there is one. */
export async function siteConfig(origin: string, env: Env, ctx: ExecutionContext, site: ClientSite): Promise<Response> {
  const cache = await caches.open('site-config');
  // Include the current repository, branch and label so a reassigned slug or rename cannot reuse an old file.
  const key = new Request(new URL(`/__config/${site.slug}/${encodeURIComponent(site.owner)}/${encodeURIComponent(site.repo)}/${encodeURIComponent(site.branch)}/${site.installation_id}/${encodeURIComponent(site.label)}`, origin));
  const cached = await cache.match(key);
  if (cached) return forMember(cached);
  try {
    const branded = brandSiteConfig(await siteRepository(env, ctx, site).configuration(), site.label);
    const stored = new Response(branded, { headers: { 'Cache-Control': 'public, max-age=60' } });
    await cache.put(key, stored.clone());
    return forMember(stored);
  } catch (error) {
    if (error instanceof Unavailable) console.error('GitHub refused a site configuration', site.slug, error.status);
    else console.error('Site configuration failed', site.slug, error instanceof Error ? error.name : 'unknown');
    return denied('Configuration indisponible depuis GitHub. Réessayez dans un instant.', 502);
  }
}
