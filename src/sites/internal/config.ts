import { isMap, parseDocument } from 'yaml';
import type { Env } from '../../env.ts';
import type { ClientSite } from './sites.ts';
import { forward, githubToken } from '../../relay/index.ts';
import { denied } from '../../responses.ts';

const BRAND_TITLE = 'yesid.dev';
const BRAND_LOGO = { src: '/login/favicon-dark.svg', show_in_header: true } as const;

/** Apply yesid.dev editor branding centrally when the Site config is a valid YAML mapping. */
export function brandSiteConfig(raw: string, siteLabel?: string): string {
  try {
    const doc = parseDocument(raw);
    if (doc.errors.length || !isMap(doc.contents)) return raw;
    const label = siteLabel?.trim();
    doc.set('app_title', label ? `${label} | ${BRAND_TITLE}` : BRAND_TITLE);
    doc.set('logo', BRAND_LOGO);
    doc.delete('logo_url');
    return String(doc);
  } catch {
    return raw;
  }
}

/** The shared copy stays inside this Worker. What leaves it is for one signed-in member only. */
const forMember = (stored: Response): Response => new Response(stored.body, {
  headers: { 'Content-Type': 'application/yaml; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
});

export async function siteConfig(request: Request, env: Env, site: ClientSite, cache: Cache): Promise<Response> {
  // Include the current repository, branch and label so a reassigned slug or rename cannot reuse an old file.
  const key = new Request(new URL(`/__config/${site.slug}/${encodeURIComponent(site.owner)}/${encodeURIComponent(site.repo)}/${encodeURIComponent(site.branch)}/${site.installation_id}/${encodeURIComponent(site.label)}`, request.url));
  const cached = await cache.match(key);
  if (cached) return forMember(cached);
  try {
    const path = `/repos/${site.owner}/${site.repo}/contents/cms/config.yml?ref=${encodeURIComponent(site.branch)}`;
    const response = await forward(path, { headers: { Accept: 'application/vnd.github.raw+json' } }, await githubToken(env, site));
    if (!response.ok) {
      console.error('GitHub refused a site configuration', site.slug, response.status);
      return denied('Configuration indisponible depuis GitHub. Réessayez dans un instant.', 502);
    }
    const branded = brandSiteConfig(await response.text(), site.label);
    const stored = new Response(branded, { headers: { 'Cache-Control': 'public, max-age=60' } });
    await cache.put(key, stored.clone());
    return forMember(stored);
  } catch (error) {
    console.error('Site configuration failed', site.slug, error instanceof Error ? error.name : 'unknown');
    return denied('Configuration indisponible depuis GitHub. Réessayez dans un instant.', 502);
  }
}
