import type { Site } from '../../relay/index.ts';
import { ACCOUNT_SCOPE, RESERVED, validSlug } from '../../shared.ts';

export { ACCOUNT_SCOPE, RESERVED, validSlug };

export const CONTENT_FILES = [/^src\/lib\/content\/[\w.-]+\.json$/, /^src\/lib\/content\/[a-z][a-z0-9-]*\/[\w.~-]+\.md$/, /^static\/images\/uploads\/[\w~-]+\.(webp|png|jpe?g|avif)$/];
export interface ClientSite extends Site {
  slug: string;
  label: string;
  installation_id: string;
}
export function findSite(db: D1Database, slug: string): Promise<ClientSite | null> {
  if (!validSlug(slug)) return Promise.resolve(null);
  return db.prepare('SELECT slug, owner, repo, branch, label, installation_id FROM site WHERE slug = ? AND retired_at IS NULL')
    .bind(slug).first<Omit<ClientSite, 'contentFiles'>>().then(row => row ? { ...row, contentFiles: CONTENT_FILES } : null);
}
export const eligible = "(m.role IN ('owner','it') OR m.confirmed_at IS NOT NULL OR m.invited_at > datetime('now','-7 days'))";
export const isMember = async (db: D1Database, slug: string, userId: string): Promise<boolean> =>
  !!await db.prepare(`SELECT role FROM membership m WHERE site_slug = ? AND user_id = ? AND ${eligible}`).bind(slug, userId).first();
/** Whether this Member holds at least one eligible membership on a live Site. */
export const hasAnySite = async (db: D1Database, userId: string): Promise<boolean> =>
  !!await db.prepare(`SELECT 1 FROM membership m JOIN site s ON s.slug = m.site_slug WHERE m.user_id = ? AND s.retired_at IS NULL AND ${eligible} LIMIT 1`).bind(userId).first();
/** Whether this address belongs to anyone with a Site. Someone removed from their last Site gets no codes. */
export const hasSite = async (db: D1Database, email: string): Promise<boolean> =>
  !!await db.prepare(`SELECT 1 FROM membership m JOIN user u ON u.id = m.user_id WHERE u.email = ? AND ${eligible} LIMIT 1`).bind(email.toLowerCase()).first();
export async function sitesFor(db: D1Database, userId: string) {
  const { results } = await db.prepare(`SELECT s.slug, s.label, m.role FROM site s
    JOIN membership m ON m.site_slug = s.slug WHERE m.user_id = ? AND s.retired_at IS NULL AND ${eligible} ORDER BY s.label, s.slug`).bind(userId).all();
  return results;
}
/**
 * Read binding from D1, never from client claims or a cached auth payload. A Site-bound session lives only while its
 * Member is still eligible on that Site; an Account-bound session (`@account`) lives while the Member holds at least
 * one eligible Site; an unbound session lives only for its first ten minutes.
 */
export async function sessionSite(db: D1Database, id: string): Promise<{ site_slug: string | null } | null> {
  // A session that still owes its second step counts as signed out everywhere (see /auth/second-factor).
  return db.prepare(`SELECT site_slug FROM session WHERE id = ? AND second_factor_due IS NULL AND (
      (site_slug = ? AND EXISTS (SELECT 1 FROM membership m JOIN site s ON s.slug = m.site_slug WHERE m.user_id = session.userId AND s.retired_at IS NULL AND ${eligible}))
      OR (site_slug IS NOT NULL AND site_slug <> ? AND EXISTS (SELECT 1 FROM membership m WHERE m.site_slug = session.site_slug AND m.user_id = session.userId AND ${eligible}))
      OR (site_slug IS NULL AND julianday(createdAt) >= julianday('now', '-10 minutes')))`).bind(id, ACCOUNT_SCOPE, ACCOUNT_SCOPE).first<{ site_slug: string | null }>();
}
