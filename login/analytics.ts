import { createAnalytics } from '@yesid/analytics/client';
import { defineAnalyticsPreset } from '@yesid/analytics/config';
import { ANALYTICS_DOMAIN, ANALYTICS_ENDPOINT } from '../src/shared.ts';
import { locales } from './copy.ts';
import { initialLocale } from './preferences.ts';

export { ANALYTICS_DOMAIN, ANALYTICS_ENDPOINT };

const PRESET = defineAnalyticsPreset({ events: [], props: { locale: locales } });
const KNOWN_PATHS = new Set(['/', '/account', '/auth/popup', '/legal/privacy', '/legal/terms', '/oauth/authorize']);

/** Reduces a page path to one of a few fixed paths, so no Client name or typed address leaves the browser. */
export function analyticsPath(pathname: string, notFound: boolean): string {
  if (notFound) return '/404';
  if (KNOWN_PATHS.has(pathname)) return pathname;
  if (/^\/[^/]+\/people$/.test(pathname)) return '/site/people';
  return /^\/[^/]+\/settings$/.test(pathname) ? '/site/settings' : '/404';
}

let started = false;

/** Counts this page once with cookieless Plausible, through the Worker relay, only on the production host. */
export function startAnalytics(): void {
  if (started) return;
  started = true;
  const notFound = document.documentElement.dataset.page === 'not-found';
  try {
    createAnalytics(PRESET, {
      domain: ANALYTICS_DOMAIN,
      endpoint: ANALYTICS_ENDPOINT,
      reducePath: path => analyticsPath(path, notFound),
      context: () => ({ locale: initialLocale() }),
    });
  } catch {}
}
