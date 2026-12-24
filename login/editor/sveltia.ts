import { savedToken, sessionKey, type Scope } from '../session.ts';
import type { Store } from '../step.ts';

/**
 * Everything Login relies on inside Sveltia CMS that Sveltia does not document: where it keeps its user and settings,
 * which addresses it asks, that clearing its user means signing out, and how it marks its theme, name and logo on the
 * page. When the pinned version changes, recheck this file and the custom properties in `public/editor/theme.css`
 * (`tests/boot.test.ts` holds the version to package.json).
 */
export const SVELTIA_VERSION = '5.15.0';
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

/** Sveltia follows the system theme until one is chosen, and marks the choice on the page. */
export function chooseTheme(theme: 'dark' | 'light'): void { const page = document.documentElement.dataset; page.theme = theme; page.autoTheming = 'false'; }
export const themeChosen = (): boolean => document.documentElement.dataset.autoTheming === 'false';

const NAME = 'Sveltia CMS', LOGO = 'img.logo';
/** Puts a title and a logo where Sveltia writes its own: the tab, the sign-in fallback and the error screen. */
export function nameSveltia(title: string, logo: string): void {
  if (document.title === NAME || document.title.endsWith(` – ${NAME}`)) document.title = document.title.slice(0, -NAME.length) + title;
  for (const image of document.querySelectorAll<HTMLImageElement>(LOGO)) {
    const source = image.getAttribute('src') ?? '';
    if (!source.startsWith('data:image/svg+xml') && !source.startsWith('/login/favicon-')) continue;
    if (source !== logo) image.setAttribute('src', logo);
    if (image.nextElementSibling?.tagName === 'H1' && image.getAttribute('data-yesid-entrance-logo') !== 'true') image.setAttribute('data-yesid-entrance-logo', 'true');
  }
  for (const heading of document.querySelectorAll(`${LOGO} ~ h1`)) if (heading.textContent?.trim() === NAME) heading.textContent = title;
}
/** Sveltia opens links outside its own address in a new tab, from a mousedown handler on the body. */
export const keepInTab = (link: HTMLAnchorElement): void => link.addEventListener('mousedown', event => { event.stopPropagation(); });

/** History also asks for each commit's body and co-authors, which the relay keeps closed: ask for the rest, and show an empty body. */
const HISTORY_EXTRAS = / messageBody(?= author )| authors\(first: \d+\) \{ nodes \{ email avatarUrl user \{ login \} \} \}/g;
function allowedHistory(body: unknown): string | undefined {
  if (typeof body !== 'string' || !body.includes('messageBody')) return undefined;
  try {
    const request = JSON.parse(body) as { query: string }, query = request.query.replace(HISTORY_EXTRAS, '');
    return query === request.query ? undefined : JSON.stringify({ ...request, query });
  } catch { return undefined; }
}
async function withEmptyBodies(response: Response): Promise<Response> {
  const text = (await response.text()).replaceAll('"messageHeadline":', '"messageBody":"","messageHeadline":'), headers = new Headers(response.headers);
  // These describe the reply as it was sent.
  for (const name of ['content-encoding', 'content-length', 'etag']) headers.delete(name);
  return new Response(text, { status: response.status, headers });
}

/** What Sveltia asks when a save's reply never arrives: the branch's last commit, and the files the save touched. */
const LAST_COMMIT = /^\s*query\([^)]*\) \{ repository\(owner: \$owner, name: \$repo\) \{ ref\(qualifiedName: \$branch\) \{ target \{ \.\.\. on Commit \{ oid committedDate message parents\(first: 2\) \{ nodes \{ oid \} \} (.+) \} \} \} \} \}\s*$/;
const ASKED_FILE = /((?:file|removed)_\d+): file\(path: ("(?:[^"\\]|\\.)*")\) \{ (?:oid|name) \}/g;
interface AskedCommit { repository: string; branch: string; files: { alias: string; path: string }[] }
function askedCommit(body: unknown): AskedCommit | undefined {
  if (typeof body !== 'string' || !body.includes('parents(first: 2)')) return undefined;
  try {
    const { query, variables } = JSON.parse(body) as { query: string; variables: Record<'owner' | 'repo' | 'branch', string> };
    const files = query.match(LAST_COMMIT)?.[1];
    if (files === undefined || files.replace(ASKED_FILE, '').trim()) return undefined;
    return { repository: `/repos/${variables.owner}/${variables.repo}`, branch: variables.branch,
      files: [...files.matchAll(ASKED_FILE)].map(([, alias, path]) => ({ alias: alias!, path: JSON.parse(path!) as string })) };
  } catch { return undefined; }
}
/** The connection that lost the reply is often back within seconds, so a question that got no whole answer is asked again for a while. */
const WAITS = [1000, 2000, 4000, 8000];
async function insist(ask: () => Promise<Response>): Promise<Response> {
  for (const wait of WAITS) {
    try { return await ask(); } catch { await new Promise(resolve => { setTimeout(resolve, wait); }); }
  }
  return ask();
}
/**
 * The relay keeps that question closed, and allows two reads that hold the answer: the last commit and its file list.
 * With it Sveltia finishes a save that landed, instead of blaming someone else's change. A failed read stays a failure.
 */
async function lastCommit({ repository, branch, files }: AskedCommit, read: (path: string) => Promise<Response>): Promise<Response> {
  const commits = await read(`${repository}/commits?sha=${encodeURIComponent(branch)}&per_page=1`);
  if (!commits.ok) return commits;
  const [last] = await commits.json() as { sha: string; parents: { sha: string }[]; commit: { message: string; committer: { date: string }; tree: { sha: string } } }[];
  if (!last) return new Response('{}', { status: 500 });
  const listing = await read(`${repository}/git/trees/${last.commit.tree.sha}?recursive=1`);
  if (!listing.ok) return listing;
  const { tree, truncated } = await listing.json() as { tree: { path: string; type: string; sha: string }[]; truncated: boolean };
  if (truncated !== false) return new Response('{}', { status: 500 });
  const blobs = new Map(tree.filter(entry => entry.type === 'blob').map(entry => [entry.path, entry.sha]));
  const target = {
    oid: last.sha, committedDate: last.commit.committer.date, message: last.commit.message.split('\n')[0], parents: { nodes: last.parents.map(parent => ({ oid: parent.sha })) },
    ...Object.fromEntries(files.map(({ alias, path }) => [alias, blobs.has(path) ? { oid: blobs.get(path), name: path } : null]))
  };
  return new Response(JSON.stringify({ data: { repository: { ref: { target } } } }), { headers: { 'Content-Type': 'application/json' } });
}
/**
 * A History entry opens an older version of the file, which the relay keeps closed too. It still shows who saved and
 * when, as a disabled button: no click reaches Sveltia, from a pointer, a keyboard or a screen reader. Call once, then
 * call the result whenever Sveltia redraws.
 */
export function closeRevisions(): () => void {
  document.addEventListener('click', event => { if ((event.target as Element | null)?.closest?.('.commits button')) event.stopImmediatePropagation(); }, true);
  return () => {
    for (const entry of document.querySelectorAll<HTMLElement>('.commits button[aria-haspopup="dialog"]')) {
      entry.removeAttribute('aria-haspopup'); entry.setAttribute('aria-disabled', 'true'); entry.tabIndex = -1;
    }
  };
}

interface Answers { slug: string; authorization: string; managedTranslation: boolean; send: typeof fetch; onEnded: () => void }
/**
 * Answers Sveltia's requests: its locale files and version from this Worker, so nothing asks a third party; its
 * configuration with the session it does not know it needs; managed translation through the Site's own proxy; whether
 * a save landed, from reads the relay allows. A 401 on any of the Site's requests means the session ended.
 */
export function answerRequests({ slug, authorization, managedTranslation, send, onEnded }: Answers): void {
  const config = `/${slug}/config.yml`, siteApi = `/${slug}/api/`;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const given = input instanceof Request ? input : undefined, url = new URL(given?.url ?? String(input), location.href);
    const locale = url.href.match(LOCALE_FILE)?.[1];
    if (locale) return send(`/editor/locales/${locale}.json`, { signal: init?.signal });
    // Safari 16 has no static `Response.json`.
    if (url.href === `${PACKAGE}/package.json`) return new Response(JSON.stringify({ version: SVELTIA_VERSION }), { headers: { 'Content-Type': 'application/json' } });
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
    const query = own && url.pathname === `${siteApi}graphql` ? options?.body : undefined, history = allowedHistory(query), asked = askedCommit(query);
    if (history) options = { ...options, body: history };
    const response = asked
      ? await insist(() => lastCommit(asked, path => send(`${siteApi}v3${path}`, { headers: { Authorization: authorization } })))
      : await send(input, options);
    if (own && (url.pathname === config || url.pathname.startsWith(siteApi)) && response.status === 401) onEnded();
    return history && response.ok ? withEmptyBodies(response) : response;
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

