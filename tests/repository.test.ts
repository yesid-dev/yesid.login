import type { Database } from 'bun:sqlite';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Env } from '../src/env.ts';
import { Refused, siteRepository, Unavailable } from '../src/relay/index.ts';
import { CONTENT_FILES } from '../src/sites/index.ts';
import { createExecutionContext, createTestDb } from './d1.ts';

const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const CONTENT = 'src/lib/content/home.json', oid = (digit: string) => digit.repeat(40);
const originalFetch = globalThis.fetch;
const { ctx, flush } = createExecutionContext();
let db: Database, env: Env, remaining: number, alerts: string[], tokens: Record<string, string>[], sent: { path: string; token: string | null; body?: string }[];
let answer: (path: string) => Response, seq = 0;
/** Each test uses its own installation, so tokens cached by another test never answer here. */
let repository: ReturnType<typeof siteRepository>;

beforeEach(() => {
  const fixture = createTestDb(); db = fixture.db;
  env = { DB: fixture.d1, GITHUB_APP_ID: 'app', GITHUB_APP_PRIVATE_KEY: privateKey, RESEND_API_KEY: 'fake', EMAIL_FROM: 'Login <login@example.test>', ALERT_EMAIL: 'operator@example.test' } as Env;
  remaining = 5000; alerts = []; tokens = []; sent = [];
  answer = path => path.includes('/commits') ? Response.json([{ sha: oid('a'), commit: { tree: { sha: oid('b') }, message: 'Update content' } }])
    : path.includes('/git/trees/') ? Response.json({ truncated: false, tree: [{ path: CONTENT, type: 'blob', sha: oid('c') }, { path: 'src/hooks.server.ts', type: 'blob', sha: oid('d') }] })
    : path === '/graphql' ? Response.json({ data: { createCommitOnBranch: { commit: { oid: oid('e') } } } }) : new Response('text');
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.resend.com') { alerts.push(JSON.parse(String(init!.body)).text); return Response.json({ id: 'mail' }); }
    if (url.pathname.endsWith('/access_tokens')) {
      const { permissions } = JSON.parse(String(init!.body)); tokens.push(permissions);
      return Response.json({ token: permissions.checks ? 'status-token' : 'content-token', expires_at: '2099-01-01T00:00:00Z' });
    }
    sent.push({ path: url.pathname + url.search, token: new Headers(init?.headers).get('Authorization'), body: init?.body as string | undefined });
    const response = answer(url.pathname);
    return new Response(response.body, { status: response.status, headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(remaining) } });
  }) as unknown as typeof fetch;
  db.exec("INSERT INTO site (slug,owner,repo,branch,label,installation_id) VALUES ('a','owner','site','main','A','1')");
  repository = siteRepository(env, ctx, { slug: 'a', owner: 'owner', repo: 'site', branch: 'main', installation_id: `repository-${++seq}`, contentFiles: CONTENT_FILES });
});
afterEach(async () => { await flush(); globalThis.fetch = originalFetch; db.close(); });

const requests: [string, () => Promise<unknown>][] = [
  ['the configuration', () => repository.configuration()],
  ['a snapshot', () => repository.snapshot()],
  ['a save', () => repository.save({ editorId: 'member', head: oid('a'), headline: 'Update content', files: [{ path: CONTENT, text: '{}' }], source: 'mcp: App (app.example.test)' })],
  ['the publish status', () => repository.publishStatus(oid('a'))]
];
for (const [name, run] of requests) test(`${name} warns the Operator when the shared GitHub budget runs low`, async () => {
  await run(); await flush();
  expect(alerts).toEqual([]);
  remaining = 499;
  await run(); await flush();
  expect(alerts).toEqual(['Failure: github-rate']);
});

test('only Content files appear, can be read or can be saved', async () => {
  const snapshot = await repository.snapshot();
  expect([...snapshot.files.keys()]).toEqual([CONTENT]);
  sent = [];
  // A path outside Content files, and a Content path paired with another file's blob.
  await expect(repository.readText(snapshot, 'src/hooks.server.ts')).rejects.toBeInstanceOf(Refused);
  await expect(repository.readText({ head: snapshot.head, files: new Map([[CONTENT, oid('d')]]) }, CONTENT)).rejects.toBeInstanceOf(Refused);
  (snapshot.files as Map<string, string>).set('src/lib/content/other.json', oid('d'));
  await expect(repository.readText(snapshot, 'src/lib/content/other.json')).rejects.toBeInstanceOf(Refused);
  await expect(repository.save({ editorId: 'member', head: oid('a'), headline: 'x', files: [{ path: '.github/workflows/ci.yml', text: '' }], source: 'mcp' })).rejects.toBeInstanceOf(Refused);
  await flush();
  expect(sent).toEqual([]);
  expect(await repository.readText(snapshot, CONTENT)).toBe('text');
  expect(db.query('SELECT count(*) AS n FROM edit_log').get()).toEqual({ n: 0 });
});

test('a save carries only the internal ID and is logged with its source', async () => {
  const saved = await repository.save({ editorId: 'member', head: oid('a'), headline: 'Write to person@example.test', files: [{ path: CONTENT, text: '{}' }], source: 'mcp: App (app.example.test)' });
  await flush();
  expect(saved?.oid).toBe(oid('e'));
  expect(sent.at(-1)!.body).toContain('Edited-by: member');
  expect(sent.at(-1)!.body).not.toContain('person@example.test');
  expect(db.query('SELECT editor_id, paths, commit_oid, site_slug, source FROM edit_log').all()).toEqual([
    { editor_id: 'member', paths: JSON.stringify([CONTENT]), commit_oid: oid('e'), site_slug: 'a', source: 'mcp: App (app.example.test)' }
  ]);
});

test('the publish status uses its own read-only token, and each token is reused', async () => {
  await repository.snapshot(); await repository.publishStatus(oid('a')); await repository.snapshot(); await repository.publishStatus(oid('a'));
  expect(tokens).toEqual([{ contents: 'write', metadata: 'read' }, { checks: 'read', statuses: 'read', contents: 'read', metadata: 'read' }]);
  expect(sent.filter(call => call.path === '/graphql').map(call => call.token)).toEqual(['Bearer status-token', 'Bearer status-token']);
});

test('a refusal from GitHub names its status and changes nothing', async () => {
  answer = () => new Response('secret detail', { status: 503 });
  const failure = await repository.configuration().catch(error => error);
  expect(failure).toBeInstanceOf(Unavailable);
  expect(failure.status).toBe(503);
  expect(failure.message).not.toContain('secret detail');
});
