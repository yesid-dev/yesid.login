// Regressions for the S15 independent security review, through the real handler, Better Auth and migrations.
import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHandler } from '../src/index.ts';
import { alertFailure } from '../src/mail/index.ts';
import { CODE_FLOOR_MS } from '../src/auth/index.ts';
import { EDITOR_HEADERS } from '../src/pages/index.ts';
import type { Env } from '../src/env.ts';
import { createExecutionContext, createTestDb } from './d1.ts';

let db: Database;
let d1: D1Database;
let sql: string[];
let mail: { to: string; body: string }[];
let resendStatus: number;
const { ctx, flush } = createExecutionContext();
const originalFetch = globalThis.fetch;

const env = (overrides: Partial<Env> = {}) => ({
  DB: d1, BETTER_AUTH_SECRET: 'fixture-only-secret-with-at-least-32-characters', RESEND_API_KEY: 'fixture-only',
  EMAIL_FROM: 'login@example.test', ALERT_EMAIL: 'alerts@example.test', ASSETS: { fetch: () => new Response('asset') }, ...overrides
}) as unknown as Env;

const timedHandler = createHandler();
const fastHandler = createHandler(undefined, { codeFloorMs: 0 });
const callWith = (target: ReturnType<typeof createHandler>) => async (path: string, init: RequestInit = {}, e = env()) => {
  const response = await target(new Request('https://login.test' + path, init), e, ctx);
  await flush();
  return response;
};
const call = callWith(fastHandler);
const timedCall = callWith(timedHandler);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const timedPost = (path: string, body: unknown) =>
  timedCall(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const requestCode = (email: string) => post('/auth/api/email-otp/send-verification-otp', { email, type: 'sign-in' });
const signIn = (email: string, otp: string) => post('/auth/api/sign-in/email-otp', { email, otp });
const lastCode = () => mail.at(-1)?.body.match(/\b\d{6}\b/)?.[0] ?? '';

beforeEach(() => {
  sql = []; mail = []; resendStatus = 200;
  ({ db, d1 } = createTestDb({ onPrepare: text => sql.push(text) }));
  db.exec(`INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES ('member','M','member@example.test',1,NULL,0,0),('removed','R','removed@example.test',1,NULL,0,0);
    INSERT INTO site (slug,owner,repo,branch,label,installation_id) VALUES ('a','owner','a','main','Site A','fake-a');
    INSERT INTO membership (site_slug,user_id,role) VALUES ('a','member','owner')`);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === 'https://api.resend.com/emails') {
      const body = String(init?.body ?? '');
      mail.push({ to: JSON.parse(body).to, body });
      return new Response('{}', { status: resendStatus });
    }
    throw Error('unexpected request');
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; db.close(); });

const timed = async (run: () => Promise<Response>) => {
  const started = performance.now();
  const response = await run();
  return { ms: performance.now() - started, status: response.status, body: await response.text() };
};

test('finding 1: known, removed and unknown addresses take the same minimum time and read the same', async () => {
  const results = await Promise.all(['member@example.test', 'removed@example.test', 'nobody@example.test'].map(async email => ({
    send: await timed(() => timedPost('/auth/api/email-otp/send-verification-otp', { email, type: 'sign-in' })),
    wrong: await timed(() => timedPost('/auth/api/sign-in/email-otp', { email, otp: '000000' }))
  })));
  for (const { send, wrong } of results) {
    expect(send.ms).toBeGreaterThanOrEqual(CODE_FLOOR_MS - 5);
    expect(wrong.ms).toBeGreaterThanOrEqual(CODE_FLOOR_MS - 5);
    expect([send.status, send.body]).toEqual([results[0].send.status, results[0].send.body]);
    expect([wrong.status, wrong.body]).toEqual([results[0].wrong.status, results[0].wrong.body]);
  }
}, 10000);

test('finding 2: sign-in sets no cookie, and a session cookie alone is never a session', async () => {
  await requestCode('member@example.test');
  const signed = await signIn('member@example.test', lastCode());
  expect(signed.status).toBe(200);
  expect(signed.headers.get('set-cookie')).toBeNull();
  const token = signed.headers.get('set-auth-token') ?? '';
  expect(token).not.toBe('');
  const cookie = `__Secure-better-auth.session_token=${encodeURIComponent(token)}; better-auth.session_token=${encodeURIComponent(token)}`;
  const attempts: Record<string, string>[] = [{ Cookie: cookie }, { Cookie: cookie, Authorization: 'Bearer ' }];
  for (const headers of attempts) {
    const session = await call('/auth/api/get-session', { headers });
    if (headers.Authorization !== undefined) expect(session.status).toBe(401);
    else expect(await session.json()).toBeNull();
  }
  const real = await call('/auth/api/get-session', { headers: { Authorization: 'Bearer ' + token } });
  expect(((await real.json()) as { user?: { id?: string } } | null)?.user?.id).toBe('member');
});

test('finding 3: an alert still goes out when the database is down', async () => {
  const down = { prepare() { throw Error('D1 unavailable'); } } as unknown as D1Database;
  await alertFailure(env({ DB: down }), 'retention');
  expect(mail.map(item => item.to)).toEqual(['alerts@example.test']);
});

test('finding 3: a refused alert gives its hour back, so the next failure tries again', async () => {
  resendStatus = 500;
  await alertFailure(env(), 'code-email', 401);
  resendStatus = 200;
  await alertFailure(env(), 'code-email', 401);
  expect(mail.length).toBe(2);
  await alertFailure(env(), 'code-email', 401);
  expect(mail.length).toBe(2);
});

test('finding 4: one address gets at most five code requests an hour, whoever asks, and the limit stores no address', async () => {
  for (let i = 0; i < 5; i++) expect((await requestCode('member@example.test')).status).toBe(200);
  expect(mail.length).toBe(5);
  const before = db.query("SELECT value FROM verification WHERE identifier LIKE 'sign-in-otp-%'").all();
  const over = await requestCode('member@example.test');
  expect([over.status, await over.json()]).toEqual([200, { success: true }]);
  expect(mail.length).toBe(5);
  expect(db.query("SELECT value FROM verification WHERE identifier LIKE 'sign-in-otp-%'").all()).toEqual(before);
  expect((await requestCode('MEMBER@example.test')).status).toBe(200);
  expect(mail.length).toBe(5);
  const keys = db.query('SELECT DISTINCT key FROM code_budget').all() as { key: string }[];
  expect(keys.length).toBe(1);
  expect(keys[0].key).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(db.query('SELECT * FROM code_budget').all())).not.toContain('member');
});

test('re-check: requests refused by the IP limit never spend an address budget', async () => {
  const fromIp = (ip: string, email: string) => post('/auth/api/email-otp/send-verification-otp', { email, type: 'sign-in' }, { 'cf-connecting-ip': ip });
  for (let i = 0; i < 5; i++) expect((await fromIp('192.0.2.1', `other${i}@example.test`)).status).toBe(200);
  for (let i = 0; i < 5; i++) expect((await fromIp('192.0.2.1', 'member@example.test')).status).toBe(429);
  expect(mail.length).toBe(0);
  expect((await fromIp('198.51.100.9', 'member@example.test')).status).toBe(200);
  expect(mail.map(item => item.to)).toEqual(['member@example.test']);
});

test('re-check: a burst of simultaneous requests from many IP addresses still gets five codes at most', async () => {
  const burst = Array.from({ length: 20 }, (_, i) => post('/auth/api/email-otp/send-verification-otp',
    { email: 'member@example.test', type: 'sign-in' }, { 'cf-connecting-ip': `198.51.100.${i + 1}` }));
  for (const response of await Promise.all(burst)) expect(response.status).toBe(200);
  expect(mail.length).toBe(5);
  expect(db.query('SELECT count(*) AS n FROM code_budget').get()).toEqual({ n: 5 });
});

test('finding 5: an auth library error never writes its message to the logs', async () => {
  const entries: unknown[][] = [];
  const saved = { error: console.error, warn: console.warn, log: console.log, info: console.info };
  console.error = console.warn = console.log = console.info = (...args: unknown[]) => { entries.push(args); };
  try {
    const broken = { ...d1, prepare: (text: string) => {
      if (/verification/i.test(text) && !/sqlite_master|pragma/i.test(text)) throw Error('person@example.test broke the query');
      return d1.prepare(text);
    } } as unknown as D1Database;
    await call('/auth/api/email-otp/send-verification-otp', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'person@example.test', type: 'sign-in' }) }, env({ DB: broken }));
    await call('/auth/api/sign-in/email-otp', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'person@example.test', otp: '000000' }) }, env({ DB: broken }));
  } finally { Object.assign(console, saved); }
  expect(JSON.stringify(entries.map(args => args.map(arg => arg instanceof Error ? `${arg.name}: ${arg.message}` : arg)))).not.toContain('person@example.test');
});

test('finding 6: a request does not read the database schema', async () => {
  await requestCode('member@example.test');
  expect(sql.filter(text => /sqlite_master|pragma_table_info|index_list/i.test(text))).toEqual([]);
});

test('finding 7: the static editor headers allow the same connections as the editor page', async () => {
  const headers = await Bun.file('public/_headers').text();
  const connect = (policy: string) => policy.split(';').map(part => part.trim()).find(part => part.startsWith('connect-src '));
  const editorBlock = headers.split(/\r?\n\r?\n/).find(block => block.startsWith('/editor/*')) ?? '';
  expect(connect(editorBlock.match(/Content-Security-Policy: (.*)/)?.[1] ?? '')).toBe(connect(EDITOR_HEADERS['Content-Security-Policy']));
});

test('site binding is one-time, narrows sites and blocks every other-site route', async () => {
  db.exec("INSERT INTO site(slug,owner,repo,branch,label,installation_id) VALUES ('b','owner','b','main','B','fake'); INSERT INTO membership(site_slug,user_id,role) VALUES ('b','member','owner')");
  await requestCode('member@example.test');
  const signed = await signIn('member@example.test', lastCode());
  const headers = { Authorization: 'Bearer ' + signed.headers.get('set-auth-token') };
  expect((await post('/auth/bind', { slug: 'missing' }, headers)).status).toBe(403);
  for (const path of ['/a/config.yml', '/a/api/v3/user', '/a/api/graphql', '/a/people/members', '/auth/session']) expect((await call(path, { headers })).status).toBe(403);
  for (const path of ['/email-otp/request-email-change', '/email-otp/change-email', '/email-otp/send-verification-otp']) expect((await post('/auth/api' + path, { type: 'email-verification', newEmail: 'new@example.test' }, headers)).status).toBe(403);
  expect((await post('/auth/bind', { slug: 'a' }, headers)).status).toBe(200);
  expect((await post('/auth/bind', { slug: 'a' }, headers)).status).toBe(200);
  expect((await post('/auth/bind', { slug: 'b' }, headers)).status).toBe(403);
  expect((await (await call('/auth/sites', { headers })).json() as { slug: string }[]).map(s => s.slug)).toEqual(['a']);
  for (const [path, method] of [['/b/config.yml', 'GET'], ['/b/api/v3/user', 'GET'], ['/b/api/graphql', 'POST'], ['/b/people/members', 'GET'], ['/b/people/members', 'POST'], ['/b/people/members/member', 'DELETE']]) expect((await call(path, { method, headers })).status).toBe(403);
  expect((await call('/auth/session', { headers })).status).toBe(200);
  expect((await post('/auth/api/email-otp/send-verification-otp', { type: 'email-verification' }, headers)).status).toBe(200);
});

test('unbound sessions expire after ten minutes, including get-session and bind', async () => {
  await requestCode('member@example.test');
  const signed = await signIn('member@example.test', lastCode());
  const headers = { Authorization: 'Bearer ' + signed.headers.get('set-auth-token') };
  db.exec("UPDATE session SET createdAt=datetime('now','-11 minutes')");
  for (const path of ['/auth/sites', '/auth/api/get-session', '/a/config.yml', '/auth/session']) expect((await call(path, { headers })).status).toBe(401);
  expect((await post('/auth/bind', { slug: 'a' }, headers)).status).toBe(401);
});

test('concurrent binding chooses exactly one eligible site and nonmembers cannot bind', async () => {
  db.exec("INSERT INTO site(slug,owner,repo,branch,label,installation_id) VALUES ('b','owner','b','main','B','fake'),('c','owner','c','main','C','fake'); INSERT INTO membership(site_slug,user_id,role) VALUES ('b','member','owner')");
  await requestCode('member@example.test');
  const signed = await signIn('member@example.test', lastCode());
  const headers = { Authorization: 'Bearer ' + signed.headers.get('set-auth-token') };
  expect((await post('/auth/bind', { slug: 'c' }, headers)).status).toBe(403);
  const responses = await Promise.all(['a', 'b'].map(slug => post('/auth/bind', { slug }, headers)));
  expect(responses.map(r => r.status).sort()).toEqual([200, 403]);
  const sites = await (await call('/auth/sites', { headers })).json() as { slug: string }[];
  expect(sites).toHaveLength(1);
  db.exec("DELETE FROM membership WHERE site_slug='" + sites[0].slug + "'");
  // Without its site's membership the bound session is no session at all.
  expect((await call('/' + sites[0].slug + '/api/v3/user', { headers })).status).toBe(401);
});

test('a session dies with the membership of its site, even when another site row remains', async () => {
  db.exec("INSERT INTO site(slug,owner,repo,branch,label,installation_id) VALUES ('b','owner','b','main','B','fake'); INSERT INTO membership(site_slug,user_id,role,invited_at) VALUES ('b','member','employee',datetime('now','-10 days'))");
  await requestCode('member@example.test');
  const signed = await signIn('member@example.test', lastCode());
  const headers = { Authorization: 'Bearer ' + signed.headers.get('set-auth-token') };
  expect((await post('/auth/bind', { slug: 'a' }, headers)).status).toBe(200);
  expect((await call('/auth/session', { headers })).status).toBe(200);
  db.exec("DELETE FROM membership WHERE site_slug='a' AND user_id='member'");
  for (const path of ['/auth/api/get-session', '/auth/session', '/auth/sites']) expect((await call(path, { headers })).status).toBe(401);
  expect((await post('/auth/api/email-otp/send-verification-otp', { type: 'email-verification' }, headers)).status).toBe(401);
});

test('a database failure after a right code still takes the full floor', async () => {
  await requestCode('member@example.test');
  const code = lastCode(), original = console.error;
  const failing = new Proxy(d1, { get: (target, property) => property !== 'prepare' ? Reflect.get(target, property)
    : (sql: string) => { if (sql.includes('second_factor_due AS due')) throw Error('member@example.test'); return target.prepare(sql); } });
  const entries: unknown[][] = []; console.error = (...args) => { entries.push(args); };
  try {
    const started = performance.now();
    const response = await timedCall('/auth/api/sign-in/email-otp', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'member@example.test', otp: code })
    }, env({ DB: failing }));
    expect(response.status).toBe(502);
    expect(performance.now() - started).toBeGreaterThanOrEqual(CODE_FLOOR_MS - 5);
    expect(JSON.stringify(entries)).not.toContain('member@example.test');
  } finally { console.error = original; }
});

test('account-scoped binding unlocks person-wide Account only, refuses every site and MCP route, and dies with the last site', async () => {
  db.exec("INSERT INTO site(slug,owner,repo,branch,label,installation_id) VALUES ('b','owner','b','main','B','fake'); INSERT INTO membership(site_slug,user_id,role) VALUES ('b','member','employee')");
  await requestCode('member@example.test');
  const signed = await signIn('member@example.test', lastCode());
  const headers = { Authorization: 'Bearer ' + signed.headers.get('set-auth-token') };
  expect((await post('/auth/bind', { slug: '@account' }, headers)).status).toBe(403);
  expect((await post('/auth/bind', { slug: 'a', scope: 'account' }, headers)).status).toBe(403);
  expect((await post('/auth/bind', { scope: 'account' }, headers)).status).toBe(200);
  expect((await post('/auth/bind', { scope: 'account' }, headers)).status).toBe(200);
  expect((await post('/auth/bind', { slug: 'a' }, headers)).status).toBe(403);
  expect((await (await call('/auth/sites', { headers })).json() as { slug: string }[]).map(s => s.slug).sort()).toEqual(['a', 'b']);
  expect((await call('/auth/session', { headers })).status).toBe(200);
  expect((await call('/auth/security', { headers })).status).toBe(200);
  expect((await post('/auth/api/email-otp/send-verification-otp', { type: 'email-verification' }, headers)).status).toBe(200);
  for (const path of ['/a/config.yml', '/a/api/v3/user', '/a/people/members', '/auth/connections', '/auth/connections/11111111-1111-4111-8111-111111111111']) {
    expect((await call(path, { headers })).status).toBe(403);
  }
  expect((await post('/oauth/authorize/request', { query: 'client_id=x' }, headers)).status).toBe(403);
  // Removing one site keeps the account session alive while another eligible site remains; removing the last kills it.
  db.exec("DELETE FROM membership WHERE site_slug='a' AND user_id='member'");
  expect((await call('/auth/session', { headers })).status).toBe(200);
  expect((await (await call('/auth/sites', { headers })).json() as { slug: string }[]).map(s => s.slug)).toEqual(['b']);
  db.exec("DELETE FROM membership WHERE site_slug='b' AND user_id='member'");
  for (const path of ['/auth/api/get-session', '/auth/session', '/auth/sites', '/auth/security']) expect((await call(path, { headers })).status).toBe(401);
});

test('a session bound to one site names that site only, for every member role, and never becomes an account session', async () => {
  db.exec("INSERT INTO site(slug,owner,repo,branch,label,installation_id) VALUES ('b','owner','b','main','B','fake'); INSERT INTO membership(site_slug,user_id,role) VALUES ('b','member','employee')");
  await requestCode('member@example.test');
  const signed = await signIn('member@example.test', lastCode());
  const headers = { Authorization: 'Bearer ' + signed.headers.get('set-auth-token') };
  expect((await call('/auth/session', { headers })).status).toBe(403);
  expect((await post('/auth/bind', { slug: 'b' }, headers)).status).toBe(200);
  expect(await (await call('/auth/session', { headers })).json()).toEqual({ id: 'member', email: 'member@example.test', sites: [{ slug: 'b', label: 'B', role: 'employee' }] });
  expect((await call('/auth/session', { method: 'POST', headers })).status).toBe(405);
  expect((await post('/auth/bind', { scope: 'account' }, headers)).status).toBe(403);
  expect((await call('/missing/settings')).status).toBe(404);
});

test('retiring a person’s last site invalidates their @account session', async () => {
  await requestCode('member@example.test');
  const signed = await signIn('member@example.test', lastCode());
  const headers = { Authorization: 'Bearer ' + signed.headers.get('set-auth-token') };
  expect((await post('/auth/bind', { scope: 'account' }, headers)).status).toBe(200);
  expect((await call('/auth/session', { headers })).status).toBe(200);
  db.exec("UPDATE site SET retired_at = datetime('now') WHERE slug = 'a'");
  for (const path of ['/auth/api/get-session', '/auth/session', '/auth/sites', '/auth/security']) {
    expect((await call(path, { headers })).status).toBe(401);
  }
});
