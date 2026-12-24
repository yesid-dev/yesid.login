export const LOCALES = ['fr', 'en', 'es'] as const;
export type Locale = typeof LOCALES[number];
export const parseLocale = (value: unknown): Locale | undefined =>
  value === 'fr' || value === 'en' || value === 'es' ? value : undefined;
export const defaultLocale = (value: unknown): Locale => parseLocale(value) ?? 'fr';

export const RESERVED = new Set(['auth', 'api', 'admin', 'login', 'editor', 'account', 'privacy', 'terms', 'legal', 'relay', 'oauth']);
/** One-time session binding scope for person-wide `/account` without binding to any Site. Never a valid slug. */
export const ACCOUNT_SCOPE = '@account';
export const SLUG = /^[a-z0-9][a-z0-9.-]{0,62}$/;
export const validSlug = (slug: string): boolean => SLUG.test(slug) && !RESERVED.has(slug);

export const ANALYTICS_DOMAIN = 'login.yesid.dev';
export const ANALYTICS_ENDPOINT = '/relay/e';

export const CODE_TTL_SECONDS = 5 * 60;
export const CODE_TTL_MS = CODE_TTL_SECONDS * 1000;

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
