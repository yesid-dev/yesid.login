import { test, expect } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { SVELTIA_VERSION } from '../login/editor/sveltia.ts';

// The same single script the build serves, run in a page that holds only what it touches.
const built = await Bun.build({ entrypoints: ['login/editor/boot.ts'], format: 'iife', target: 'browser' });
const source = await built.outputs[0]!.text();
type MockNode = {
  tagName: string;
  id?: string;
  className?: string;
  href?: string;
  title?: string;
  hidden?: boolean;
  type?: string;
  target?: string;
  textContent?: string;
  attributes: Record<string, string>;
  children: MockNode[];
  listeners: Record<string, ((event?: any) => void)[]>;
  onclick?: () => void;
  onload?: () => void;
  focused?: boolean;
  append(...elements: MockNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(name: string, callback: (event?: any) => void): void;
  contains(target: unknown): boolean;
  focus(): void;
  remove(): void;
};
function createNode(tagName: string): MockNode {
  const node: MockNode = {
    tagName,
    attributes: {},
    children: [],
    listeners: {},
    append(...elements: MockNode[]) { this.children.push(...elements); },
    setAttribute(name: string, value: string) { this.attributes[name] = value; },
    addEventListener(name: string, callback: (event?: any) => void) { (this.listeners[name] ??= []).push(callback); },
    contains(target: unknown): boolean { return target === this || this.children.some(child => child.contains(target)); },
    focus() { this.focused = true; },
    remove() { this.hidden = true; }
  };
  return node;
}
function findAll(nodes: MockNode[], predicate: (node: MockNode) => boolean): MockNode[] {
  const found: MockNode[] = [];
  for (const node of nodes) {
    if (predicate(node)) found.push(node);
    found.push(...findAll(node.children, predicate));
  }
  return found;
}
function textOf(node: MockNode): string {
  return (node.textContent ?? '') + node.children.map(textOf).join('');
}
async function boot(options: { token?: string; member?: boolean; expired?: boolean; role?: string; language?: string; label?: string; hash?: string; holdFrame?: boolean; theme?: 'dark' | 'light'; translate?: 'managed'; initialPrefs?: Record<string, unknown>; translateStatus?: number; repository?: (path: string) => Response } = { token: 'fake' }) {
  let stored: string | null = options.token ? JSON.stringify({ backendName: 'github', token: options.token }) : null;
  const waits: number[] = [], navigations: string[] = [], scripts: MockNode[] = [], calls: { path: string; init?: RequestInit }[] = [];
  const panels: MockNode[] = [];
  let frame = () => {};
  let timer: () => void = () => {};
  const listeners: Record<string, ((event?: any) => void)[]> = {};
  const docListeners: Record<string, ((event?: any) => void)[]> = {};
  const entries = new Map<string, string>();
  if (stored) entries.set('login.session.a', stored);
  entries.set('login.session.b', JSON.stringify({ token: 'other' }));
  entries.set('sveltia-cms.user', JSON.stringify({ token: 'legacy' }));
  if (options.theme) entries.set('theme', options.theme);
  if (options.initialPrefs) entries.set('sveltia-cms.prefs', JSON.stringify(options.initialPrefs));
  const icon = () => ({ href: '/login/favicon-dark.svg', getAttribute(this: { href: string }) { return this.href; } });
  const icons = [icon(), icon()];
  const logos: MockNode[] = [];
  const headings: MockNode[] = [];
  const observers: { target: unknown; callback: (records: { addedNodes?: unknown[] }[]) => void }[] = [];
  class MockMutationObserver {
    constructor(private callback: (records: { addedNodes?: unknown[] }[]) => void) {}
    observe(target: unknown) { observers.push({ target, callback: this.callback }); }
  }
  const surface = { content: '#141414' };
  const description = { content: 'Modifiez votre site. Edit your site. Edita tu sitio.' };
  const head = {};
  const body = { textContent: '', append: (element: MockNode) => { if (element.id !== 'editor-start') scripts.push(element); else panels.push(element); } };
  const sandbox = {
    URLSearchParams, matchMedia: () => ({ matches: false }),
    MutationObserver: MockMutationObserver,
    requestAnimationFrame: (callback: () => void) => { frame = callback; if (!options.holdFrame) callback(); },
    JSON, URL, Request, Response, Headers, Date, encodeURIComponent,
    location: { pathname: '/a/', hash: options.hash ?? '', href: 'https://login.test/a/', origin: 'https://login.test', replace: (path: string) => navigations.push(path) },
    localStorage: { getItem: (key: string) => key === 'login.language' ? options.language : entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); }, removeItem: (key: string) => { entries.delete(key); } },
    document: {
      title: 'Éditeur du site | yesid.dev',
      documentElement: { lang: 'fr', dataset: { theme: options.theme ?? 'dark', ...(options.translate ? { translate: options.translate } : {}) } as Record<string, string> },
      head,
      getElementById: () => null,
      querySelector: (selector: string) => selector === 'link[rel="icon"]' ? icons[0] : selector === 'meta[name="theme-color"]' ? surface : selector === 'meta[name="description"]' ? description : null,
      querySelectorAll: (selector: string) => selector === 'link[rel="icon"]' ? icons : selector === 'img.logo' ? logos : selector === 'img.logo ~ h1' ? headings : [],
      addEventListener: (name: string, callback: (event?: any) => void) => { (docListeners[name] ??= []).push(callback); },
      body,
      createElement: createNode
    },
    setInterval: (callback: () => void) => { timer = callback; }, setTimeout: (callback: () => void, wait: number) => { waits.push(wait); callback(); },
    window: { addEventListener: (name: string, callback: (event?: any) => void) => { (listeners[name] ??= []).push(callback); }, fetch: async (path: string, init?: RequestInit) => {
      calls.push({ path, init });
      if (path === '/auth/session') return options.expired ? Response.json({}, { status: 401 })
        : Response.json({ id: 'member', email: 'member@example.test', sites: options.member === false ? [] : [{ slug: 'a', role: options.role, ...(options.label ? { label: options.label } : {}) }] });
      if (path === '/auth/api/sign-out') return Response.json({ success: true });
      if (path === '/a/api/graphql') return Response.json({ data: { repository: { history_0: { target: { history: { nodes: [{ oid: '1', messageHeadline: 'Update…' }] } } } } } });
      if (path.startsWith('/a/api/v3/') && options.repository) return options.repository(path.slice('/a/api/v3'.length));
      if (path === '/a/api/translate') return Response.json({ candidates: [{ content: { parts: [{ text: '["Hello"]' }] } }] }, { status: options.translateStatus ?? 200 });
      return Response.json({ message: 'Sign in required' }, { status: 401 });
    } }
  };
  runInNewContext(source, sandbox);
  await new Promise(resolve => setTimeout(resolve, 0));
  const finishLoad = () => { scripts.find(node => node.tagName === 'script')?.onload?.(); };
  return {
    waits, icons, logos, headings, observers, head, body, surface, description, panels, frame: () => frame(), entries, sandbox, navigations, scripts, calls, finishLoad,
    find: (predicate: (node: MockNode) => boolean) => findAll(scripts, predicate),
    fire: (name: string, event?: any) => listeners[name]?.forEach(callback => callback(event)),
    fireDoc: (name: string, event?: any) => docListeners[name]?.forEach(callback => callback(event)),
    mutate: (target: unknown, records: { addedNodes?: unknown[] }[] = [{ addedNodes: [{}] }]) => observers.filter(entry => entry.target === target).forEach(entry => entry.callback(records)),
    remove: () => { entries.delete('login.session.a'); },
    timer: async () => { timer(); await new Promise(resolve => setTimeout(resolve, 0)); }
  };
}
test('boot only loads Sveltia after session and membership checks', async () => {
  const state = await boot();
  expect(state.calls.map(call => call.path)).toEqual(['/auth/session']);
  expect(state.scripts.map(node => node.tagName)).toEqual(['div', 'script']);
  expect(state.navigations).toEqual([]);
});
test('dock stays hidden until Sveltia loads and leaves the screen while an entry is open', async () => {
  const state = await boot({ token: 'fake', role: 'owner', hash: '#/collections/pages/entries/area' });
  const dock = state.find(item => item.className === 'login-dock')[0]!;
  expect(dock.hidden).toBe(true);
  state.finishLoad();
  expect(dock.hidden).toBe(true);
  for (const [hash, hidden] of [['#/collections/pages', false], ['#/collections/posts/new', true], ['#/collections/pages/entries/home', true], ['#/assets', false], ['', false], ['#/collections/entries', false]] as const) {
    state.sandbox.location.hash = hash; state.fire('hashchange');
    expect(dock.hidden).toBe(hidden);
  }
});
test('missing or expired session returns to the current site sign-in', async () => {
  for (const options of [{}, { token: 'expired', expired: true }]) {
    const state = await boot(options); expect(state.scripts).toHaveLength(0); expect(state.navigations).toEqual(['/?site=a']);
  }
});
test('nonmember returns to site choice without starting Sveltia', async () => {
  const state = await boot({ token: 'fake', member: false }); expect(state.scripts).toHaveLength(0); expect(state.navigations).toEqual(['/']);
});
test('removing entry posts JSON sign-out with the in-memory bearer then goes home', async () => {
  const state = await boot(); state.remove(); await state.timer();
  const call = state.calls.find(call => call.path.endsWith('/sign-out'))!;
  expect(call.init?.body).toBe('{}');
  expect(new Headers(call.init?.headers).get('Content-Type')).toBe('application/json');
  expect(new Headers(call.init?.headers).get('Authorization')).toBe('Bearer fake');
  expect(state.navigations).toEqual(['/']);
});
test('only the configuration request gains the session, and only on this origin', async () => {
  const state = await boot();
  await state.sandbox.window.fetch('/a/config.yml', { headers: { Accept: 'text/yaml' } });
  const sent = new Headers(state.calls.at(-1)?.init?.headers);
  expect(sent.get('Authorization')).toBe('Bearer fake');
  expect(sent.get('Accept')).toBe('text/yaml');
  await state.sandbox.window.fetch('https://elsewhere.test/a/config.yml');
  expect(new Headers(state.calls.at(-1)?.init?.headers).has('Authorization')).toBe(false);
  await state.sandbox.window.fetch('/b/config.yml');
  expect(new Headers(state.calls.at(-1)?.init?.headers).has('Authorization')).toBe(false);
});
test('relay 401 clears storage and retains site in the sign-in URL', async () => {
  const state = await boot(); await state.sandbox.window.fetch('/a/api/v3/user');
  expect(state.navigations).toEqual(['/?site=a']);
});

test('People and Switch links default invalid language to French and share the dock', async () => {
  for (const role of ['owner', 'it', 'employee']) for (const [language, expectedLang, peopleLabel, switchLabel] of [
    ['fr', 'fr', 'Personnes', 'Changer de site'],
    ['en', 'en', 'People', 'Switch sites'],
    ['es', 'es', 'Personas', 'Cambiar de sitio'],
    ['bad', 'fr', 'Personnes', 'Changer de site']
  ]) {
    const state = await boot({ token: 'fake', role, language });
    const links = state.find(item => item.href === `/a/people?lang=${expectedLang}`);
    expect(links).toHaveLength(role === 'employee' ? 0 : 1);
    if (links.length) { expect(textOf(links[0])).toBe(peopleLabel); expect(links[0].title).toBe(peopleLabel); }
    const switchLink = state.find(item => item.className === 'login-switch')[0]!;
    expect(switchLink.href).toBe(`/?site=a&switch=1&lang=${expectedLang}`);
    expect(textOf(switchLink)).toBe(switchLabel);
  }
});

test('the Sveltia contract names the version package.json pins', async () => {
  const { dependencies } = await Bun.file('package.json').json() as { dependencies: Record<string, string> };
  expect(SVELTIA_VERSION).toBe(dependencies['@sveltia/cms']!);
});

test('the theme uses only custom properties the pinned Sveltia has', async () => {
  const names = (text: string) => new Set(text.match(/--sui-[a-z0-9-]+/g));
  const known = names(await Bun.file('node_modules/@sveltia/cms/dist/sveltia-cms.js').text());
  expect([...names(await Bun.file('public/editor/theme.css').text())].filter(name => !known.has(name))).toEqual([]);
});

test('History asks only for what the relay answers, and reads an empty commit body', async () => {
  const state = await boot({ token: 'fake', role: 'owner' });
  const query = 'query { history(first: 100) { nodes { oid messageHeadline messageBody author { name email avatarUrl user { login } } authors(first: 3) { nodes { email avatarUrl user { login } } } committedDate } } }';
  const reply = await state.sandbox.window.fetch('/a/api/graphql', { method: 'POST', body: JSON.stringify({ query, variables: {} }) });
  expect(JSON.parse(String(state.calls.at(-1)?.init?.body)).query).toBe('query { history(first: 100) { nodes { oid messageHeadline author { name email avatarUrl user { login } } committedDate } } }');
  expect(await reply.text()).toContain('[{"oid":"1","messageBody":"","messageHeadline":"Update…"}]');
  // Every other request keeps its body and its reply, whatever a person writes in it.
  const body = JSON.stringify({ query: 'mutation($input: X!) { save(input: $input) }', variables: { input: { message: 'Fix messageBody author names' } } });
  const other = await state.sandbox.window.fetch('/a/api/graphql', { method: 'POST', body });
  expect(state.calls.at(-1)?.init?.body).toBe(body);
  expect(await other.text()).toContain('[{"oid":"1","messageHeadline":"Update…"}]');
});

test('after a lost reply, the last commit and its files come from reads the relay allows', async () => {
  const ask = (rest = '') => JSON.stringify({ variables: { owner: 'o', repo: 'r', branch: 'main' }, query: ` query($owner: String!, $repo: String!, $branch: String!) { repository(owner: $owner, name: $repo) { ref(qualifiedName: $branch) { target { ... on Commit { oid committedDate message parents(first: 2) { nodes { oid } } file_0: file(path: "src/lib/content/a.json") { oid } removed_0: file(path: "src/lib/content/gone.json") { name }${rest} } } } } } ` });
  const commit = { sha: 'c2', parents: [{ sha: 'c1' }], commit: { message: 'Update home\n\nEdited-by: member', committer: { date: '2026-01-02T00:00:00Z' }, tree: { sha: 't2' } } };
  const tree = [{ path: 'src/lib/content/a.json', type: 'blob', sha: 'b1' }, { path: 'src/lib/content', type: 'tree', sha: 't1' }];
  const start = (listing: unknown) => boot({ token: 'fake', role: 'owner', repository: path => Response.json(path.includes('/commits') ? [commit] : listing) });
  const post = (state: Awaited<ReturnType<typeof boot>>, body: string) => state.sandbox.window.fetch('/a/api/graphql', { method: 'POST', body });

  const state = await start({ tree, truncated: false }), before = state.calls.length;
  expect(await (await post(state, ask())).json()).toEqual({ data: { repository: { ref: { target: {
    oid: 'c2', committedDate: '2026-01-02T00:00:00Z', message: 'Update home', parents: { nodes: [{ oid: 'c1' }] },
    file_0: { oid: 'b1', name: 'src/lib/content/a.json' }, removed_0: null
  } } } } });
  const reads = state.calls.slice(before);
  expect(reads.map(call => call.path)).toEqual(['/a/api/v3/repos/o/r/commits?sha=main&per_page=1', '/a/api/v3/repos/o/r/git/trees/t2?recursive=1']);
  expect(reads.every(call => new Headers(call.init?.headers).get('Authorization') === 'Bearer fake')).toBe(true);

  // A question it does not know in full goes to the relay, which decides.
  await post(state, ask(' tree { oid }'));
  expect(state.calls.at(-1)?.path).toBe('/a/api/graphql');
  // A path GitHub allows but a person rarely types, and a file too large for Sveltia to compare.
  const odd = 'src/lib/content/é "b" \\ {c}.json', unusual = await start({ tree: [{ path: odd, type: 'blob', sha: 'b2' }], truncated: false });
  const target = (await (await post(unusual, ask(` file_1: file(path: ${JSON.stringify(odd)}) { name }`))).json() as { data: { repository: { ref: { target: Record<string, unknown> } } } }).data.repository.ref.target;
  expect([target.file_0, target.file_1]).toEqual([null, { oid: 'b2', name: odd }]);

  // Without both facts there is no answer: Sveltia then keeps the text and says the save failed.
  const answers = (commits: () => Response, files: () => Response) => boot({ token: 'fake', role: 'owner', repository: path => path.includes('/commits') ? commits() : files() });
  const last = () => Response.json([commit]), list = () => Response.json({ tree, truncated: false });
  for (const [commits, files, status] of [
    [() => Response.json({}, { status: 502 }), list, 502], [last, () => Response.json({}, { status: 502 }), 502],
    [() => Response.json([]), list, 500], [last, () => Response.json({ tree, truncated: true }), 500]
  ] as const) {
    const without = await answers(commits, files);
    expect((await post(without, ask())).status).toBe(status);
    expect(without.waits).toEqual([]);
  }
  for (const [commits, files] of [[() => Response.json({}, { status: 401 }), list], [last, () => Response.json({}, { status: 401 })]] as const) {
    const ended = await answers(commits, files);
    await post(ended, ask());
    expect(ended.navigations).toHaveLength(1);
  }
  // A connection that comes back in time still gives the answer, wherever it broke; one that does not is a failed save.
  let breaks = 0;
  const back = await answers(() => { if (breaks++ === 0) throw new TypeError('Failed to fetch'); return last(); }, () => breaks++ < 4 ? new Response('{"tree": [') : list());
  expect((await post(back, ask())).ok).toBe(true);
  expect(back.waits).toEqual([1000, 2000]);
  const gone = await answers(() => { throw new TypeError('Failed to fetch'); }, list);
  await expect(post(gone, ask())).rejects.toThrow('Failed to fetch');
  expect(gone.waits).toEqual([1000, 2000, 4000, 8000]);
});

test('only pinned supported locale requests are rewritten without credentials', async () => {
  const state = await boot();
  for (const locale of ['fr', 'es-CO', 'en-CA']) {
    await state.sandbox.window.fetch(`https://unpkg.com/@sveltia/cms@${SVELTIA_VERSION}/locales/${locale}.json`);
    expect(state.calls.at(-1)?.path).toBe(`/editor/locales/${locale}.json`);
    expect(new Headers(state.calls.at(-1)?.init?.headers).has('Authorization')).toBe(false);
  }
  const count = state.calls.length;
  const update = await state.sandbox.window.fetch('https://unpkg.com/@sveltia/cms/package.json');
  expect(await update.json()).toEqual({ version: SVELTIA_VERSION }); expect(state.calls).toHaveLength(count);
  await state.sandbox.window.fetch('https://elsewhere.test/locales/fr.json');
  expect(state.calls.at(-1)?.path).toBe('https://elsewhere.test/locales/fr.json');
});

test('Sveltia storage wrapper is scoped and foreign storage events cannot replace the token', async () => {
  const state = await boot();
  expect(state.entries.has('sveltia-cms.user')).toBe(false);
  expect(JSON.parse(state.sandbox.localStorage.getItem('sveltia-cms.user')!).token).toBe('fake');
  state.sandbox.localStorage.setItem('sveltia-cms.user', JSON.stringify({ token: 'refreshed' }));
  expect(JSON.parse(state.entries.get('login.session.a')!).token).toBe('refreshed');
  expect(JSON.parse(state.entries.get('login.session.b')!).token).toBe('other');
  const adopted: unknown[] = [];
  state.sandbox.window.addEventListener('storage', (event: any) => adopted.push(event));
  state.fire('storage', { key: 'login.session.b', newValue: 'other' });
  state.fire('storage', { key: 'sveltia-cms.user', newValue: 'legacy' });
  expect(adopted).toEqual([]);
  state.fire('storage', { key: 'login.session.a', newValue: 'same' });
  expect(adopted).toEqual([{ key: 'sveltia-cms.user', newValue: 'same' }]);
});

// Account access: every signed-in role gets its own site context.
test('My account and Site settings are localized for every role and hide over existing and new entries', async () => {
  for (const role of ['owner', 'it', 'employee']) for (const [language, accountLabel, settingsLabel] of [
    ['fr', 'Mon compte', 'Paramètres du site'],
    ['en', 'My account', 'Site settings'],
    ['es', 'Mi cuenta', 'Configuración del sitio']
  ]) {
    const state = await boot({ token: 'fake', role, language });
    state.finishLoad();
    const dock = state.find(item => item.className === 'login-dock')[0]!;
    const accountLink = state.find(item => item.href === `/account?site=a&lang=${language}`)[0];
    const settingsLink = state.find(item => item.href === `/a/settings?lang=${language}`)[0];
    expect(accountLink).toBeDefined();
    expect(textOf(accountLink!)).toBe(accountLabel);
    expect(settingsLink).toBeDefined();
    expect(textOf(settingsLink!)).toBe(settingsLabel);
    expect(settingsLink!.title).toBe(settingsLabel);
    for (const [hash, hidden] of [['#/collections/pages/entries/home', true], ['#/collections/pages/new', true], ['#/collections/pages', false], ['#/assets', false]] as const) {
      state.sandbox.location.hash = hash; state.fire('hashchange');
      expect(dock.hidden).toBe(hidden);
    }
  }
});

test('H-3 background tab has a heading before its first animation frame; only status waits', async () => {
  const state = await boot({ token: 'fake', holdFrame: true });
  const title = state.panels[0].children.find(element => element.tagName === 'h1')!;
  const status = state.panels[0].children.find(element => element.className === 'editor-status')!;
  expect(title.textContent).toBe('Ouverture de votre éditeur…');
  expect(status.textContent ?? '').toBe('');
  state.frame(); expect(status.textContent).toBe(title.textContent);
});

test('document title and description adopt the site label once validated, localized per language', async () => {
  for (const [language, expectedTitle, expectedDescription] of [
    ['fr', 'FG Massages | Éditeur | yesid.dev', 'Modifiez le contenu de FG Massages sur login.yesid.dev.'],
    ['en', 'FG Massages | Editor | yesid.dev', 'Edit FG Massages content on login.yesid.dev.'],
    ['es', 'FG Massages | Editor | yesid.dev', 'Edita el contenido de FG Massages en login.yesid.dev.']
  ]) {
    const state = await boot({ token: 'fake', role: 'owner', language, label: 'FG Massages' });
    expect(state.sandbox.document.title).toBe(expectedTitle);
    expect(state.description.content).toBe(expectedDescription);
  }
});

test('editor utility links stop mousedown bubbling so Sveltia keeps navigation in the same tab', async () => {
  const state = await boot({ token: 'fake', role: 'owner', language: 'en' });
  const links = state.find(item => ['login-people', 'login-settings', 'login-switch', 'login-account'].includes(item.className ?? ''));
  expect(links.map(link => link.className)).toEqual(['login-account', 'login-settings', 'login-switch', 'login-people']);
  for (const link of links) {
    expect(link.target).toBeUndefined();
    expect(link.listeners.mousedown).toHaveLength(1);
    let stopped = false;
    link.listeners.mousedown[0]({ stopPropagation: () => { stopped = true; } });
    expect(stopped).toBe(true);
  }
});

test('theme button toggles light and dark, persists both theme stores, and mobile FAB expands and collapses cleanly', async () => {
  for (const [language, toLight, toDark, openLabel, closeLabel] of [
    ['fr', 'Thème clair', 'Thème sombre', 'Menu du compte', 'Fermer le menu'],
    ['en', 'Light theme', 'Dark theme', 'Account menu', 'Close menu'],
    ['es', 'Tema claro', 'Tema oscuro', 'Menú de cuenta', 'Cerrar el menú']
  ] as const) {
    const state = await boot({ token: 'fake', role: 'owner', language, theme: 'dark' });
    const dock = state.find(item => item.className === 'login-dock')[0]!;
    const button = state.find(item => item.className === 'login-theme')[0]!;
    const toggle = state.find(item => item.className === 'login-fab-toggle')[0]!;
    expect(dock.hidden).toBe(true);
    expect(dock.attributes['data-open']).toBe('false');
    expect(toggle.attributes['aria-expanded']).toBe('false');
    expect(toggle.attributes['aria-label']).toBe(openLabel);
    expect(textOf(button)).toBe(toLight);
    expect(button.attributes['data-next-theme']).toBe('light');
    expect(JSON.parse(state.entries.get('sveltia-cms.prefs')!).theme).toBe('dark');

    state.finishLoad();
    expect(dock.hidden).toBe(false);

    toggle.onclick!();
    expect(dock.attributes['data-open']).toBe('true');
    expect(toggle.attributes['aria-expanded']).toBe('true');
    expect(toggle.attributes['aria-label']).toBe(closeLabel);

    button.onclick!();
    expect(state.sandbox.document.documentElement.dataset.theme).toBe('light');
    expect(state.sandbox.document.documentElement.dataset.autoTheming).toBe('false');
    expect(state.entries.get('theme')).toBe('light');
    expect(JSON.parse(state.entries.get('sveltia-cms.prefs')!).theme).toBe('light');
    expect(state.icons.every(icon => icon.href === '/login/favicon-light.svg')).toBe(true);
    expect(state.surface.content).toBe('#F3F6FB');
    expect(textOf(button)).toBe(toDark);
    expect(button.attributes['data-next-theme']).toBe('dark');

    state.fireDoc('keydown', { key: 'Escape' });
    expect(dock.attributes['data-open']).toBe('false');
    expect(toggle.focused).toBe(true);

    toggle.onclick!();
    expect(dock.attributes['data-open']).toBe('true');
    state.fireDoc('click', { target: createNode('div') });
    expect(dock.attributes['data-open']).toBe('false');

    toggle.onclick!();
    state.sandbox.location.hash = '#/collections/pages/entries/home';
    state.fire('hashchange');
    expect(dock.hidden).toBe(true);
    expect(dock.attributes['data-open']).toBe('false');
  }
});

test('fallback Sveltia entrance and error branding is replaced with yesid.dev and stays synced with theme', async () => {
  const state = await boot({ token: 'fake', role: 'owner', language: 'en', label: 'Example', theme: 'dark' });
  const heading = createNode('H1');
  heading.textContent = 'Sveltia CMS';
  const logo: MockNode & { nodeType?: number; src?: string; nextElementSibling?: MockNode; getAttribute?: (name: string) => string | null } = {
    ...createNode('IMG'),
    nodeType: 1,
    src: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    nextElementSibling: heading,
    getAttribute(name: string) { return name === 'src' ? (this.attributes.src ?? this.src ?? null) : (this.attributes[name] ?? null); }
  };
  state.logos.push(logo);
  state.headings.push(heading);
  state.sandbox.document.title = 'Sveltia CMS';
  // Text-node insertions (nodeType 3) or empty mutations inside the CMS do not trigger a branding scan.
  state.mutate(state.body, [{ addedNodes: [{ nodeType: 3 }] }]);
  expect(heading.textContent).toBe('Sveltia CMS');
  state.mutate(state.body, [{ addedNodes: [logo] }]);
  expect(logo.attributes.src).toBe('/login/favicon-dark.svg');
  expect(logo.attributes['data-yesid-entrance-logo']).toBe('true');
  expect(heading.textContent).toBe('Example | yesid.dev');
  expect(state.sandbox.document.title).toBe('Example | yesid.dev');

  // Switching theme also switches the branded logo to the light variant.
  const button = state.find(item => item.className === 'login-theme')[0]!;
  button.onclick!();
  expect(logo.attributes.src).toBe('/login/favicon-light.svg');

  // A later title rewrite from Sveltia is caught by the head observer too.
  state.sandbox.document.title = 'Error – Sveltia CMS';
  state.mutate(state.head);
  expect(state.sandbox.document.title).toBe('Error – Example | yesid.dev');
});

test('managed translation seeds Sveltia Gemini prefs and routes Gemini requests through the site proxy', async () => {
  const state = await boot({ token: 'fake', role: 'owner', translate: 'managed', initialPrefs: { theme: 'light' } });
  const prefs = JSON.parse(state.entries.get('sveltia-cms.prefs')!);
  expect(prefs.theme).toBe('light');
  expect(prefs.defaultTranslationService).toBe('google-ai');
  expect(prefs.apiKeys['google-ai']).toMatch(/^AQ\.[a-zA-Z0-9._-]{20,}$/);

  const response = await state.sandbox.window.fetch(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': prefs.apiKeys['google-ai'] },
      body: JSON.stringify({ contents: [{ parts: [{ text: 'Bonjour' }] }] })
    }
  );
  expect(response.status).toBe(200);
  const forwarded = state.calls.find(call => call.path === '/a/api/translate');
  expect(forwarded).toBeDefined();
  expect(new Headers(forwarded!.init?.headers).get('Authorization')).toBe('Bearer fake');
  expect(new Headers(forwarded!.init?.headers).get('x-goog-api-key')).toBeNull();
  expect(forwarded!.init?.body).toBe(JSON.stringify({ contents: [{ parts: [{ text: 'Bonjour' }] }] }));

  // Session expiry on the translation proxy signs the editor out cleanly.
  const expired = await boot({ token: 'fake', role: 'owner', translate: 'managed', translateStatus: 401 });
  const unauth = await expired.sandbox.window.fetch(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    { method: 'POST', body: '{}' }
  );
  expect(unauth.status).toBe(401);
  expect(expired.navigations).toEqual(['/?site=a']);

  // An existing user-supplied Gemini key survives managed mode untouched and is never sent to the proxy.
  const userKey = 'AIzaSyA12345678901234567890123456789012';
  const preserved = await boot({ token: 'fake', role: 'owner', translate: 'managed', initialPrefs: { defaultTranslationService: 'google', apiKeys: { 'google-ai': userKey } } });
  expect(JSON.parse(preserved.entries.get('sveltia-cms.prefs')!)).toEqual({ defaultTranslationService: 'google-ai', apiKeys: { 'google-ai': userKey } });
  const preservedResponse = await preserved.sandbox.window.fetch(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': userKey }, body: '{}' }
  );
  expect(preservedResponse.status).toBe(200);
  const preservedCall = preserved.calls.find(call => call.path === '/a/api/translate')!;
  expect(new Headers(preservedCall.init?.headers).get('x-goog-api-key')).toBeNull();

  // Turning managed translation off clears the placeholder sentinel so BYOK remains clean.
  const byok = await boot({ token: 'fake', role: 'owner', initialPrefs: { defaultTranslationService: 'google-ai', apiKeys: { 'google-ai': prefs.apiKeys['google-ai'] } } });
  expect(JSON.parse(byok.entries.get('sveltia-cms.prefs')!).apiKeys['google-ai']).toBeUndefined();
});
