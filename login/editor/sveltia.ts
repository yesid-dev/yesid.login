import { savedToken, sessionKey, type Scope } from '../session.ts';
import type { Store } from '../step.ts';

/**
 * Everything Login relies on inside Sveltia CMS that Sveltia does not document: where it keeps its user and settings,
 * which addresses it asks, and that clearing its user means signing out. Recheck this file, and only this file, when
 * the pinned version changes (`tests/boot.test.ts` holds the version to package.json).
 */
export const SVELTIA_VERSION = '0.261.0';
const USER = 'sveltia-cms.user';
const SETTINGS = 'sveltia-cms.prefs';
const PACKAGE = 'https://unpkg.com/@sveltia/cms';
const LOCALE_FILE = new RegExp(`^${PACKAGE.replaceAll('.', '\\.')}@${SVELTIA_VERSION.replaceAll('.', '\\.')}/locales/(fr|es-CO|en-CA)\\.json$`);
/** The hash Sveltia uses while an entry is open. */
export const ENTRY_HASH = /^#\/collections\/[^/]+\/(?:entries|new)(?:\/|$)/;

const GEMINI_ORIGIN = 'https://generativelanguage.googleapis.com';
const GEMINI_PATH = /^\/v1beta\/models\/[^/]+:generateContent$/;
/** Not a secret: it only has the shape Sveltia expects of a Gemini key, so Translate works without one. */
const MANAGED_GEMINI_KEY = 'AQ.yesid-managed-translation-proxy';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Reads one property of a browser object, keeping its methods bound to it. */
const reflect = (target: object, property: PropertyKey): unknown => {
  const value: unknown = Reflect.get(target, property, target);
  return typeof value === 'function' ? value.bind(target) : value;
};

/**
 * Sveltia keeps one signed-in user per origin; Login keeps one per Site. From here on Sveltia reads and writes this
 * Site's entry under its own fixed key, and never hears of another Site's.
 */
export function isolateUser(scope: Scope): { storage: Store; listen: typeof window.addEventListener } {
  const key = sessionKey(scope), storage = globalThis.localStorage, listen = window.addEventListener.bind(window);
  storage.removeItem(USER);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: new Proxy(storage, {
    get(target, property) {
      if (property === 'getItem' || property === 'setItem' || property === 'removeItem') {
        return (name: string, value: string) => target[property](name === USER ? key : name, value);
      }
      return property === 'clear' ? () => target.removeItem(key) : reflect(target, property);
    }
  }) });
  window.addEventListener = (type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
    if (type !== 'storage' || !callback) return listen(type, callback as EventListener, options);
    listen('storage', event => {
      if (event.key === USER || (event.key?.startsWith('login.session.') && event.key !== key)) return;
      const seen = event.key === key ? new Proxy(event, { get: (target, property) => property === 'key' ? USER : reflect(target, property) }) : event;
      if (typeof callback === 'function') callback.call(window, seen); else callback.handleEvent(seen);
    }, options);
  };
  return { storage, listen };
}

/** Merges into Sveltia's settings; whatever else the person chose there stays. Blocked storage leaves them as they are. */
export function updateSettings(storage: Store, change: (settings: Record<string, unknown>) => Record<string, unknown>): void {
  try {
    const stored: unknown = JSON.parse(storage.getItem(SETTINGS) || '{}'), settings = isRecord(stored) ? stored : {};
    const next = change(settings);
    if (JSON.stringify(next) !== JSON.stringify(settings)) storage.setItem(SETTINGS, JSON.stringify(next));
  } catch { /* Sveltia falls back to its defaults. */ }
}

/** With managed translation, Sveltia offers Gemini at once. A key the person typed stays theirs, and is never sent. */
export const prepareTranslation = (storage: Store, managed: boolean): void => updateSettings(storage, settings => {
  const keys = isRecord(settings.apiKeys) ? settings.apiKeys : {}, own = keys['google-ai'];
  if (managed) {
    return { ...settings, defaultTranslationService: 'google-ai', apiKeys: { ...keys, 'google-ai': typeof own === 'string' && own.trim() ? own : MANAGED_GEMINI_KEY } };
  }
  if (own !== MANAGED_GEMINI_KEY) return settings;
  const { 'google-ai': _placeholder, ...others } = keys;
  return { ...settings, apiKeys: others };
});

interface Answers { slug: string; authorization: string; managedTranslation: boolean; send: typeof fetch; onEnded: () => void }
/**
 * Answers Sveltia's requests: its locale files and version from this Worker, so nothing asks a third party; its
 * configuration with the session it does not know it needs; managed translation through the Site's own proxy. A 401
 * on any of the Site's requests means the session ended.
 */
export function answerRequests({ slug, authorization, managedTranslation, send, onEnded }: Answers): void {
  const config = `/${slug}/config.yml`, siteApi = `/${slug}/api/`;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const given = input instanceof Request ? input : undefined, url = new URL(given?.url ?? String(input), location.href);
    const locale = url.href.match(LOCALE_FILE)?.[1];
    if (locale) return send(`/editor/locales/${locale}.json`, { signal: init?.signal });
    if (url.href === `${PACKAGE}/package.json`) return Response.json({ version: SVELTIA_VERSION });
    if (managedTranslation && url.origin === GEMINI_ORIGIN && GEMINI_PATH.test(url.pathname)) {
      const signal = init?.signal ?? given?.signal;
      const response = await send(`/${slug}/api/translate`, {
        method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        body: init?.body ?? await given?.clone().text(), ...(signal ? { signal } : {})
      });
      if (response.status === 401) onEnded();
      return response;
    }
    const own = url.origin === location.origin;
    let options = init;
    // Sveltia loads its configuration without a session, and only Members may read it.
    if (own && url.pathname === config) {
      const headers = new Headers(init?.headers ?? given?.headers);
      headers.set('Authorization', authorization);
      options = { ...init, headers };
    }
    const response = await send(input, options);
    if (own && (url.pathname === config || url.pathname.startsWith(siteApi)) && response.status === 401) onEnded();
    return response;
  }) as typeof fetch;
}

/**
 * Sveltia signs out by clearing its user. Storage events tell of other tabs; Sveltia's own writes in this tab send
 * none, so the entry is checked twice a second.
 */
export function onUserCleared(storage: Store, scope: Scope, listen: typeof window.addEventListener, cleared: () => void): void {
  const check = () => { if (!savedToken(storage, scope)) cleared(); };
  setInterval(check, 500);
  listen('storage', check);
}

