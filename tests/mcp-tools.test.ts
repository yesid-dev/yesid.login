import { afterEach, beforeEach, expect, test } from 'bun:test';
import { keyedDigest } from '../src/auth/index.ts';
import { createWorld, sha } from './mcp-fixture.ts';

const originalFetch = globalThis.fetch;
let world: ReturnType<typeof createWorld>, token: string;
beforeEach(async () => { world = createWorld(); token = (await world.connect()).access_token; });
afterEach(async () => { await world.flush(); globalThis.fetch = originalFetch; world.db.close(); });

const HOME_FR = 'src/lib/content/home.fr.json', HOME_EN = 'src/lib/content/home.en.json';
const shaOf = (path: string) => sha(path, world.github.files);
const update = (files: unknown[], summary?: string) => world.tool(token, 'update_content', { files, ...(summary ? { summary } : {}) });

test('initialize negotiates a supported version, and tools/list follows the granted scope', async () => {
  const init = await (await world.rpc(token, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } })).json() as { result: Record<string, any> };
  expect(init.result.protocolVersion).toBe('2025-03-26');
  expect(init.result.capabilities).toEqual({ tools: {} });
  expect(init.result.instructions).toContain('Site A');
  const names = async (access: string) => ((await (await world.rpc(access, 'tools/list')).json()) as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name);
  expect(await names(token)).toEqual(['get_site_schema', 'read_page', 'list_entries', 'read_entry', 'list_media', 'update_content', 'get_publish_status']);
  const reader = (await world.connect({ write: false })).access_token;
  expect(await names(reader)).not.toContain('update_content');
  const refused = await world.tool(reader, 'update_content', { files: [{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { title: 'X' } }] });
  expect(refused.status).toBe(403);
  expect(world.github.commits).toHaveLength(0);
});

test('the schema comes from the Site configuration, and only Content files are offered', async () => {
  const { data } = await world.tool(token, 'get_site_schema');
  expect(data.locales).toEqual(['fr', 'en']);
  expect(data.pages.map((page: { name: string }) => page.name)).toEqual(['home']);
  expect(data.unsupported).toEqual(['pages/settings: not a Content file']);
  const fields = Object.fromEntries(data.pages[0].fields.map((field: { name: string }) => [field.name, field]));
  expect(fields.theme).toMatchObject({ options: [{ value: 'calm', label: 'Calm' }, { value: 'bold', label: 'Bold' }], i18n: 'same value in every language' });
  expect(fields.steps).toMatchObject({ min: 2, max: 2 });
  expect(fields.title.hint).toBe('Shown at the top');
  expect(fields.map.editable).toBe(false);
  expect(data.collections[0]).toMatchObject({ name: 'posts', canCreate: true, entryPath: 'src/lib/content/posts/<slug>.<locale>.md' });
});

test('read tools return each language with its sha, and never a file outside Content files', async () => {
  const page = await world.tool(token, 'read_page', { collection: 'pages', page: 'home' });
  expect(page.data.files).toEqual([
    { locale: 'fr', path: HOME_FR, sha: shaOf(HOME_FR), data: { title: 'Accueil', theme: 'calm', steps: [{ title: 'Un' }, { title: 'Deux' }], hero: { heading: 'Bonjour', badge: 'Neuf', layout: 'wide' } } },
    { locale: 'en', path: HOME_EN, sha: shaOf(HOME_EN), data: { title: 'Home', theme: 'calm', steps: [{ title: 'One' }, { title: 'Two' }], hero: { heading: 'Hello', badge: 'Neuf' } } }
  ]);
  const entry = await world.tool(token, 'read_entry', { collection: 'posts', slug: 'hello', locale: 'en' });
  expect(entry.data.files).toEqual([{ locale: 'en', path: 'src/lib/content/posts/hello.en.md', sha: shaOf('src/lib/content/posts/hello.en.md'), data: { title: 'Hello', date: '2026-01-01', body: 'First text.' } }]);
  expect((await world.tool(token, 'list_entries', { collection: 'posts' })).data.entries.map((item: { slug: string }) => item.slug)).toEqual(['hello']);
  expect((await world.tool(token, 'list_media')).data.media).toEqual([{ value: '/images/uploads/photo.webp', path: 'static/images/uploads/photo.webp' }]);
  expect((await world.tool(token, 'read_page', { collection: 'pages', page: 'settings' })).isError).toBe(true);
  const outside = ['src/routes/settings.json', '.github/workflows/deploy.yml', 'cms/config.yml'].map(shaOf);
  expect(world.github.calls.filter(call => outside.some(hash => call.endsWith(hash)))).toEqual([]);
});

test('a multi-language change is one guarded commit, attributed by internal ID, and logged as a Connection edit', async () => {
  const result = await update([
    { path: HOME_FR, sha: shaOf(HOME_FR), patch: { title: 'Bienvenue', theme: 'bold', photo: '/images/uploads/photo.webp' } },
    { path: HOME_EN, sha: shaOf(HOME_EN), patch: { title: 'Welcome', theme: 'bold', photo: '/images/uploads/photo.webp' } }
  ], 'Refresh the home page');
  expect(result.isError).toBe(false);
  expect(world.github.commits).toHaveLength(1);
  const { body, input } = world.github.commits[0];
  expect(input.fileChanges.additions.map((file: { path: string }) => file.path)).toEqual([HOME_FR, HOME_EN]);
  expect(input.message).toEqual({ headline: 'Refresh the home page', body: 'Edited-by: a-user' });
  expect(input.branch).toEqual({ repositoryNameWithOwner: 'owner/a', branchName: 'main' });
  expect(body).not.toContain('a@example.test');
  expect(JSON.parse(world.github.files.get(HOME_FR)!)).toEqual({ title: 'Bienvenue', theme: 'bold', photo: '/images/uploads/photo.webp', steps: [{ title: 'Un' }, { title: 'Deux' }], hero: { heading: 'Bonjour', badge: 'Neuf', layout: 'wide' } });
  expect(result.data.files).toEqual([{ path: HOME_FR, sha: shaOf(HOME_FR) }, { path: HOME_EN, sha: shaOf(HOME_EN) }]);
  await world.flush();
  expect(world.db.query('SELECT editor_id, site_slug, source, commit_oid FROM edit_log').get()).toEqual({ editor_id: 'a-user', site_slug: 'a', source: 'mcp: Test App (app.example.test)', commit_oid: result.data.commit });
});

test('a stale sha fails the whole edit with a conflict and writes nothing', async () => {
  const result = await update([
    { path: HOME_FR, sha: shaOf(HOME_FR), patch: { title: 'Bienvenue' } },
    { path: HOME_EN, sha: 'a'.repeat(40), patch: { title: 'Welcome' } }
  ]);
  expect(result.data).toMatchObject({ error: 'CONFLICT', conflicts: [{ path: HOME_EN, expected: 'a'.repeat(40), current: shaOf(HOME_EN) }] });
  expect(world.github.commits).toHaveLength(0);
});

test('values are checked against the schema before anything is written', async () => {
  const issues = async (patch: Record<string, unknown>, path = HOME_FR) => {
    const result = await update([{ path, sha: shaOf(path), patch }]);
    expect(result.data.error).toBe('VALIDATION_FAILED');
    return result.data.issues.map((issue: { field: string }) => issue.field);
  };
  expect(await issues({ secret: 'x' })).toEqual(['secret']);
  const sneaky = await update([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: JSON.parse('{"__proto__":{"title":"x"}}') }]);
  expect(sneaky.data.error ?? sneaky.data.unchanged).toBeTruthy();
  expect(({} as Record<string, unknown>).title).toBeUndefined();
  expect(await issues({ theme: 'loud' })).toContain('theme');
  expect(await issues({ steps: [{ title: 'Seul' }] })).toEqual(['steps']);
  expect(await issues({ steps: [{ title: 'Un' }, { title: '' }] })).toEqual(['steps[1].title']);
  expect(await issues({ photo: 'https://tracker.example.test/pixel.png' })).toContain('photo');
  expect(await issues({ title: null })).toEqual(['title']);
  expect(await issues({ map: '{"type":"Point"}' })).toContain('map');
  expect(await issues({ date: '2026-02-30' }, 'src/lib/content/posts/hello.fr.md')).toContain('date');
  expect(world.github.commits).toHaveLength(0);
});

test('a value shared by every language changes in every language file at once', async () => {
  const alone = await update([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { theme: 'bold' } }]);
  expect(alone.data.issues).toEqual([{ path: '', field: 'theme', reason: `is the same in every language: also change ${HOME_EN} in this call` }]);
  const different = await update([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { theme: 'bold' } }, { path: HOME_EN, sha: shaOf(HOME_EN), patch: { theme: 'calm' } }]);
  expect(different.data.error).toBe('VALIDATION_FAILED');
  expect(world.github.commits).toHaveLength(0);
});

test('paths outside Content files never reach GitHub', async () => {
  for (const path of ['.github/workflows/deploy.yml', 'src/routes/settings.json', 'cms/config.yml', 'src/lib/content/../../routes/settings.json']) {
    const result = await update([{ path, sha: null, patch: { x: 'y' } }]);
    expect(result.data.error).toBe('VALIDATION_FAILED');
  }
  expect(world.github.commits).toHaveLength(0);
  expect(world.github.files.get('src/routes/settings.json')).toBe('{"x":"secret setting"}\n');
});

test('a new entry is created with a null sha, in the default language first', async () => {
  const path = 'src/lib/content/posts/second-note.fr.md';
  const english = await update([{ path: 'src/lib/content/posts/second-note.en.md', sha: null, patch: { title: 'Second', date: '2026-03-01', body: 'Text.' } }]);
  expect(english.data.error).toBe('VALIDATION_FAILED');
  const created = await update([{ path, sha: null, patch: { title: 'Deuxième', date: '2026-03-01', body: 'Du **texte**.' } }]);
  expect(created.isError).toBe(false);
  expect(world.github.files.get(path)).toBe("---\ntitle: Deuxième\ndate: '2026-03-01'\n---\nDu **texte**.\n");
  expect((await update([{ path, sha: null, patch: { title: 'Again', date: '2026-03-01', body: 'x' } }])).data.error).toBe('CONFLICT');
});

test('a branch that moved is retried when these files did not change, and refused when they did', async () => {
  world.github.moveHeadOnce = files => files.set('src/lib/content/posts/hello.en.md', "---\ntitle: Hi\ndate: '2026-01-01'\n---\nOther.\n");
  const retried = await update([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { title: 'Bienvenue' } }]);
  expect(retried.isError).toBe(false);
  expect(world.github.commits).toHaveLength(2);

  const before = shaOf(HOME_EN);
  world.github.moveHeadOnce = files => files.set(HOME_EN, '{"title":"Changed in the Editor","theme":"calm","steps":[{"title":"a"},{"title":"b"}]}\n');
  const conflict = await update([{ path: HOME_EN, sha: before, patch: { title: 'Welcome' } }]);
  expect(conflict.data.error).toBe('CONFLICT');
  expect(JSON.parse(world.github.files.get(HOME_EN)!).title).toBe('Changed in the Editor');
});

test('publish status reads checks with a separate read-only token, and says what is missing when GitHub refuses it', async () => {
  world.github.checkRuns = [{ name: 'deploy', status: 'COMPLETED', conclusion: 'FAILURE' }];
  const failed = await world.tool(token, 'get_publish_status');
  expect(failed.data).toMatchObject({ isLatest: true, state: 'failure', checks: [{ name: 'deploy', state: 'failure' }] });

  const other = await world.connect();
  world.db.exec("UPDATE site SET installation_id = 'mcp-a-refused' WHERE slug = 'a'");
  world.github.statusTokens = 'refuse';
  const unknown = await world.tool(other.access_token, 'get_publish_status');
  expect(unknown.data).toMatchObject({ state: 'unknown', checks: [] });
  expect(unknown.data.note).toContain('Checks');
});

test('oversized and malformed messages are refused before any tool runs', async () => {
  const big = await world.call('/a/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(600 * 1024) } }) });
  expect(big.status).toBe(413);
  const batch = await world.call('/a/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: '[]' });
  expect(batch.status).toBe(400);
  expect((await world.rpc(token, 'resources/list')).status).toBe(200);
  expect(((await (await world.rpc(token, 'resources/list')).json()) as { error: { code: number } }).error.code).toBe(-32601);
});

const POST_FR = 'src/lib/content/posts/hello.fr.md';
const issuesOf = async (files: unknown[]) => {
  const result = await update(files);
  expect(result.data.error).toBe('VALIDATION_FAILED');
  return result.data.issues.map((issue: { path: string; field: string }) => `${issue.path}#${issue.field}`);
};

test('new files, list items and nested objects must give every required field', async () => {
  expect(await issuesOf([{ path: 'src/lib/content/posts/empty.fr.md', sha: null, patch: {} }])).toEqual([
    'src/lib/content/posts/empty.fr.md#title', 'src/lib/content/posts/empty.fr.md#date', 'src/lib/content/posts/empty.fr.md#body'
  ]);
  expect(await issuesOf([{ path: POST_FR, sha: shaOf(POST_FR), patch: { tags: [{}] } }])).toEqual([`${POST_FR}#tags[0].name`]);
  world.github.files.set(HOME_FR, JSON.stringify({ title: 'Accueil', theme: 'calm', steps: [{ title: 'Un' }, { title: 'Deux' }] }) + '\n');
  world.github.files.set(HOME_EN, JSON.stringify({ title: 'Home', theme: 'calm', steps: [{ title: 'One' }, { title: 'Two' }] }) + '\n');
  expect(await issuesOf([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { hero: {} } }])).toEqual([`${HOME_FR}#hero.heading`]);
  // Optional, read-only and unsupported fields may stay out; an existing file missing an old required field stays editable.
  expect((await update([{ path: POST_FR, sha: shaOf(POST_FR), patch: { tags: [{ name: 'news' }] } }])).isError).toBe(false);
  expect(world.github.commits).toHaveLength(1);
});

test('language rules hold inside objects: shared values change everywhere, untranslated ones only in the default language', async () => {
  expect(await issuesOf([{ path: HOME_EN, sha: shaOf(HOME_EN), patch: { hero: { badge: 'New' } } }])).toEqual([`#hero.badge`]);
  expect(await issuesOf([{ path: HOME_EN, sha: shaOf(HOME_EN), patch: { hero: { layout: 'narrow' } } }])).toEqual([`${HOME_EN}#hero.layout`]);
  const both = await update([
    { path: HOME_FR, sha: shaOf(HOME_FR), patch: { hero: { badge: 'Nouveau', layout: 'narrow' } } },
    { path: HOME_EN, sha: shaOf(HOME_EN), patch: { hero: { badge: 'Nouveau' } } }
  ]);
  expect(both.isError).toBe(false);
  expect(JSON.parse(world.github.files.get(HOME_EN)!).hero).toEqual({ heading: 'Hello', badge: 'Nouveau' });

  // Creating a secondary-locale translation matches untouched sibling shared fields, and omitting an optional shared field on a new object is refused.
  expect((await update([{ path: 'src/lib/content/posts/second.fr.md', sha: null, patch: { title: 'Deux', date: '2026-03-01', body: 'Texte' } }])).isError).toBe(false);
  expect(await issuesOf([{ path: 'src/lib/content/posts/second.en.md', sha: null, patch: { title: 'Two', date: '2026-03-02', body: 'Text' } }])).toEqual(['#date']);
  expect((await update([{ path: 'src/lib/content/posts/second.en.md', sha: null, patch: { title: 'Two', date: '2026-03-01', body: 'Text' } }])).isError).toBe(false);

  world.github.files.set(HOME_EN, JSON.stringify({ title: 'Home', theme: 'calm', steps: [{ title: 'One' }, { title: 'Two' }] }) + '\n');
  expect(await issuesOf([{ path: HOME_EN, sha: shaOf(HOME_EN), patch: { hero: { heading: 'Hello' } } }])).toEqual(['#hero.badge']);
});

test('polynomial patterns, backreferences, required booleans and empty multi-image entries are checked', async () => {
  const { riskyPattern } = await import('../src/mcp/internal/schema.ts');
  expect(riskyPattern('^[a-z]+.*[a-z]+.*[a-z]+$')).toBe(true);
  expect(riskyPattern('a+a+b')).toBe(true);
  expect(riskyPattern('^foo|a+a+b')).toBe(true);
  expect(riskyPattern('^a*a*a?a?a?a?a?a?b$')).toBe(true);
  expect(riskyPattern('^([a-z]+)\\1$')).toBe(true);
  expect(riskyPattern('^(?<x>[a-z]+)\\k<x>$')).toBe(true);
  expect(riskyPattern('^\\d{3}-\\d{4}$')).toBe(false);
  expect(riskyPattern('^https?://[a-z0-9.-]+(/[a-z0-9./_-]*)?$')).toBe(false);

  const extra = createWorld();
  extra.github.files.set('cms/config.yml', extra.github.files.get('cms/config.yml')!
    .replace('      - { name: body, label: Body, widget: richtext, i18n: true }',
      '      - { name: featured, label: Featured, widget: boolean, i18n: true }\n      - { name: draft, label: Draft, widget: boolean, i18n: true, required: false }\n      - { name: gallery, label: Gallery, widget: image, multiple: true, i18n: true, required: false }\n      - { name: body, label: Body, widget: richtext, i18n: true }'));
  const t = (await extra.connect({ write: true })).access_token;
  const missingBool = await extra.tool(t, 'update_content', { files: [{ path: 'src/lib/content/posts/new-post.fr.md', sha: null, patch: { title: 'T', date: '2026-03-01', body: 'B' } }] });
  expect(missingBool.data.issues.map((i: { field: string }) => i.field)).toEqual(['featured']);
  const emptyGallery = await extra.tool(t, 'update_content', { files: [{ path: 'src/lib/content/posts/new-post.fr.md', sha: null, patch: { title: 'T', date: '2026-03-01', featured: false, gallery: [''], body: 'B' } }] });
  expect(emptyGallery.data.issues.map((i: { field: string }) => i.field)).toEqual(['gallery[0]']);
  const wrongEmpty = await extra.tool(t, 'update_content', { files: [{ path: 'src/lib/content/posts/new-post.fr.md', sha: null, patch: { title: 'T', date: '2026-03-01', featured: false, draft: '', gallery: '', body: 'B' } }] });
  expect(wrongEmpty.data.issues.map((i: { field: string }) => i.field)).toEqual(['draft', 'gallery']);
  expect(await issuesOf([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { hero: [] } }])).toEqual([`${HOME_FR}#hero`, '#hero.badge']);
  const ok = await extra.tool(t, 'update_content', { files: [{ path: 'src/lib/content/posts/new-post.fr.md', sha: null, patch: { title: 'T', date: '2026-03-01', featured: false, gallery: ['/images/uploads/photo.webp'], body: 'B' } }] });
  expect(ok.isError).toBe(false);
});

test('slow patterns stay read-only and patterned values have a length cap', async () => {
  const { data } = await world.tool(token, 'get_site_schema');
  const fields = Object.fromEntries(data.pages[0].fields.map((field: { name: string }) => [field.name, field]));
  expect(fields.code.editable).toBe(false);
  expect(fields.phone.editable).toBeUndefined();
  expect(await issuesOf([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { code: 'a'.repeat(30) + '!' } }])).toEqual([`${HOME_FR}#code`]);
  expect(await issuesOf([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { phone: '555-0100'.repeat(200) } }])).toEqual([`${HOME_FR}#phone`]);
  expect(await issuesOf([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { phone: '5550100' } }])).toEqual([`${HOME_FR}#phone`]);
  expect((await update([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { phone: '555-0100' } }])).isError).toBe(false);
});

test('dates and times must be ISO 8601, and select values keep their exact type', async () => {
  expect(await issuesOf([{ path: POST_FR, sha: shaOf(POST_FR), patch: { updated: 'hello 1' } }])).toEqual([`${POST_FR}#updated`]);
  expect(await issuesOf([{ path: POST_FR, sha: shaOf(POST_FR), patch: { legacy: '01/02/2026' } }])).toEqual([`${POST_FR}#legacy`]);
  expect(await issuesOf([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { columns: 2 } }])).toEqual([`${HOME_FR}#columns`]);
  const saved = await update([{ path: POST_FR, sha: shaOf(POST_FR), patch: { updated: '2026-03-01T09:30:00Z' } }, { path: HOME_FR, sha: shaOf(HOME_FR), patch: { columns: '2' } }]);
  expect(saved.isError).toBe(false);
  expect(JSON.parse(world.github.files.get(HOME_FR)!).columns).toBe('2');
});

test('saves have their own lower budget per Connection', async () => {
  const { id } = world.db.query('SELECT id FROM mcp_grant').get() as { id: string };
  const key = await keyedDigest(world.env.BETTER_AUTH_SECRET, 'mcp-write', id);
  world.db.exec(`INSERT INTO code_budget (key, started_at) SELECT '${key}', unixepoch() FROM (SELECT value FROM json_each('${JSON.stringify(Array.from({ length: 60 }, (_, index) => index))}'))`);
  const refused = await update([{ path: HOME_FR, sha: shaOf(HOME_FR), patch: { title: 'Bienvenue' } }]);
  expect(refused.data.error).toBe('RATE_LIMITED');
  expect(world.github.commits).toHaveLength(0);
  expect((await world.tool(token, 'read_page', { collection: 'pages', page: 'home', locale: 'fr' })).isError).toBe(false);
});
