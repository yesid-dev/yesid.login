import { parse, stringify } from 'yaml';
import type { Env } from '../../env.ts';
import type { ClientSite } from './sites.ts';
import { siteRepository, Unavailable } from '../../relay/index.ts';
import { denied } from '../../responses.ts';

const BRAND_TITLE = 'yesid.dev';
const BRAND_LOGO = { src: '/login/favicon-dark.svg', show_in_header: true } as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Turns off what no Site can turn on, wherever a collection or a field repeats it. The AI options would send content to
 * a provider for more than the translation the privacy policy describes. A field's own default values are content, and
 * stay as written.
 */
function closeOptions(value: unknown, owner = ''): void {
  if (Array.isArray(value)) { for (const item of value) closeOptions(item); return; }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const closed = key === 'use_ai' || (key === 'assistant' && owner === 'editor') || (key === 'image_creation' && owner === 'media_libraries')
      || (key === 'media_library' && isRecord(child) && child.name === 'image_creation');
    // A fieldset can be called `default`, and Sveltia's own media library is.
    if (closed) delete value[key]; else if (key !== 'default' || owner === 'fieldsets' || owner === 'media_libraries') closeOptions(child, key);
  }
}

/**
 * What every Site's Editor shares: yesid.dev's name and logo, and only the features Login stands behind. It works on the
 * configuration as Sveltia resolves it, with its anchors and merges followed. One that is not a configuration at all
 * goes through as it is, for Sveltia to explain.
 */
export function brandSiteConfig(raw: string, siteLabel?: string): string {
  let config: unknown;
  try { config = parse(raw, { merge: true, maxAliasCount: -1 }); } catch { return raw; }
  if (!isRecord(config)) return raw;
  closeOptions(config);
  // A service worker would keep signed-in pages in the browser. The last two are on unless a configuration says otherwise.
  const { ai_providers: _providers, service_worker: _worker, logo_url: _logo, editor, media_libraries: media, ...rest } = config, label = siteLabel?.trim();
  return stringify({
    ...rest, app_title: label ? `${label} | ${BRAND_TITLE}` : BRAND_TITLE, logo: BRAND_LOGO,
    editor: { ...(isRecord(editor) ? editor : {}), assistant: false },
    media_libraries: { ...(isRecord(media) ? media : {}), image_creation: false }
  }, { lineWidth: 0, aliasDuplicateObjects: false });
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
