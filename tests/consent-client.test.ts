import { expect, test } from 'bun:test';
import { afterSignIn, createConsentController, resourceSlug, type ConsentState } from '../login/oauth/consent-controller.ts';
import { createConnectionsController, siteMcpUrl, type ConnectionsState } from '../login/oauth/connections-controller.ts';
import { connectionsCopy } from '../login/oauth/copy.ts';
import type { FetchLike, Store } from '../login/step.ts';

const ORIGIN = 'https://login.test';
const memory = (entries: Record<string, string> = {}): Store & { map: Map<string, string> } => {
  const map = new Map(Object.entries(entries));
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: key => { map.delete(key); } };
};
const SEARCH = '?' + new URLSearchParams({ client_id: 'dcr_1', redirect_uri: 'https://app.example.test/cb', resource: `${ORIGIN}/example/mcp`, state: 's' }).toString();

function consent(fetch: FetchLike, options: { token?: boolean; session?: Store; search?: string } = {}) {
  const local = memory(options.token === false ? {} : { 'login.session.example': JSON.stringify({ token: 'tok' }) });
  const session = options.session ?? memory(), assigned: string[] = [], replaced: string[] = [];
  let state!: ConsentState;
  const controller = createConsentController({ search: options.search ?? SEARCH, origin: ORIGIN, locale: 'es', fetch, localStorage: local, sessionStorage: session, assign: url => assigned.push(url), replace: url => replaced.push(url) }, value => { state = value; });
  return { controller, session, assigned, replaced, get state() { return state ?? controller.state; } };
}
const shown = { client: { name: 'Test App', host: 'app.example.test' }, site: { label: 'Example' }, scopes: ['content:read', 'content:write'], email: 'a@example.test', review: 'r1' };

test('the resource names the Site, and only this origin\'s /<slug>/mcp counts', () => {
  expect(resourceSlug(`${ORIGIN}/example/mcp`, ORIGIN)).toBe('example');
  for (const value of [null, 'https://evil.example.test/example/mcp', `${ORIGIN}/oauth/mcp`, `${ORIGIN}/example/mcp?x=1`, `${ORIGIN}/example/other`]) expect(resourceSlug(value, ORIGIN)).toBeUndefined();
});

test('siteMcpUrl builds the exact Site MCP resource URL and rejects invalid slugs or origins', () => {
  const built = siteMcpUrl(ORIGIN, 'example');
  expect(built).toBe(`${ORIGIN}/example/mcp`);
  expect(resourceSlug(built ?? null, ORIGIN)).toBe('example');
  expect(siteMcpUrl('http://127.0.0.1:8799/account?site=example', 'cafe.arona')).toBe('http://127.0.0.1:8799/cafe.arona/mcp');
  for (const slug of ['', 'oauth', 'admin', 'login', 'Bad_Slug', '../other']) expect(siteMcpUrl(ORIGIN, slug)).toBeUndefined();
  for (const origin of ['', 'not-a-url', 'javascript:alert(1)', 'ftp://login.test']) expect(siteMcpUrl(origin, 'example')).toBeUndefined();
  for (const locale of ['fr', 'en', 'es'] as const) {
    const copy = connectionsCopy[locale];
    for (const key of ['endpointLabel', 'endpointHint', 'copyEndpoint', 'copiedEndpoint', 'copyFailed', 'helpPrompt', 'helpLink'] as const) {
      expect(copy[key].length).toBeGreaterThan(0);
      expect(copy[key]).not.toContain('\u2014');
    }
  }
});

test('without a session it goes through sign-in once, and sign-in comes back to the same request', async () => {
  const c = consent(async () => Response.json(shown), { token: false });
  await c.controller.load();
  expect(c.replaced).toEqual(['/?site=example']);
  expect(afterSignIn(c.session, '/other/')).toBe('/other/');
  const back = afterSignIn(c.session, '/example/');
  expect(back.startsWith('/oauth/authorize?')).toBe(true);
  expect(new URLSearchParams(back.split('?')[1]).get('resource')).toBe(`${ORIGIN}/example/mcp`);
  // Back from sign-in but still signed out: no loop, the person chooses.
  const again = consent(async () => new Response(null, { status: 401 }), { session: c.session });
  await again.controller.load();
  expect(again.state).toEqual({ stage: 'stopped', reason: 'sessionEnded' });
  expect(again.replaced).toEqual([]);
});

test('approving sends the write choice and what was shown, and follows the redirect the Worker returns', async () => {
  const bodies: Record<string, unknown>[] = [], languages: (string | null)[] = [];
  const c = consent(async (url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    languages.push(new Headers(init?.headers).get('X-Login-Language'));
    return url.endsWith('/request') ? Response.json(shown) : Response.json({ redirect: 'https://app.example.test/cb?code=c&state=s' });
  });
  await c.controller.load();
  expect(c.state).toMatchObject({ stage: 'consent', app: 'Test App', host: 'app.example.test', site: 'Example', canWrite: true });
  await c.controller.decide(true, true);
  expect(bodies[1]).toEqual({ query: SEARCH.slice(1), decision: 'approve', write: true, review: 'r1' });
  expect(languages).toEqual(['es', 'es']);
  expect(c.assigned).toEqual(['https://app.example.test/cb?code=c&state=s']);
});

test('when the app\'s details changed since they were shown, Allow shows them again instead of proceeding', async () => {
  let requests = 0;
  const c = consent(async url => {
    if (url.endsWith('/request')) return Response.json({ ...shown, client: { name: requests++ ? 'Renamed App' : 'Test App', host: 'app.example.test' }, review: 'r' + requests });
    return new Response('{"error":"changed"}', { status: 409 });
  });
  await c.controller.load();
  await c.controller.decide(true, false);
  expect(c.state).toMatchObject({ stage: 'consent', app: 'Renamed App', review: 'r2', failed: 'changed', busy: false });
  expect(c.assigned).toEqual([]);
});

test('refusals and failures stop with a message instead of redirecting', async () => {
  for (const [status, reason] of [[403, 'noAccess'], [400, 'invalid'], [429, 'rate'], [502, 'failed']] as const) {
    const c = consent(async () => new Response('{}', { status }));
    await c.controller.load();
    expect(c.state).toEqual({ stage: 'stopped', reason });
    expect(c.assigned).toEqual([]);
  }
  const invalid = consent(async () => Response.json(shown), { search: '?client_id=x' });
  await invalid.controller.load();
  expect(invalid.state).toEqual({ stage: 'stopped', reason: 'invalid' });
});

test('the Account section never leaves the page: a 401 or any failure shows its own message and Retry', async () => {
  for (const respond of [async () => new Response(null, { status: 401 }), async () => new Response(null, { status: 502 }), async () => { throw new TypeError('offline'); }]) {
    let state!: ConnectionsState;
    const location = { replaced: 0, assigned: 0 };
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { replace: () => { location.replaced++; }, assign: () => { location.assigned++; } } });
    const controller = createConnectionsController({ slug: 'example', locale: 'en', localStorage: memory({ 'login.session.example': JSON.stringify({ token: 'tok' }) }), fetch: respond }, value => { state = value; });
    await controller.load();
    expect(state).toMatchObject({ loaded: false, failed: true, message: connectionsCopy.en.loadFailed });
    expect(location).toEqual({ replaced: 0, assigned: 0 });
  }
  let state!: ConnectionsState;
  const signedOut = createConnectionsController({ slug: 'example', locale: 'en', localStorage: memory(), fetch: async () => Response.json([]) }, value => { state = value; });
  await signedOut.load();
  expect(state).toMatchObject({ failed: true });
  Reflect.deleteProperty(globalThis, 'location');
});

test('Account lists connected apps and disconnects one', async () => {
  const calls: string[] = [], rows = [{ id: '11111111-1111-4111-8111-111111111111', clientName: 'Test App', clientHost: 'app.example.test', scopes: ['content:read'], createdAt: 1, lastUsedAt: null }];
  let state!: ConnectionsState;
  const controller = createConnectionsController({
    slug: 'example', locale: 'en', localStorage: memory({ 'login.session.example': JSON.stringify({ token: 'tok' }) }),
    fetch: async (url, init) => { calls.push(`${init?.method ?? 'GET'} ${url}`); return init?.method === 'DELETE' ? Response.json({ success: true }) : Response.json(rows); }
  }, value => { state = value; });
  await controller.load();
  expect(state.rows).toEqual(rows);
  await controller.disconnect(rows[0]);
  expect(calls).toEqual(['GET /auth/connections', `DELETE /auth/connections/${rows[0].id}`]);
  expect(state).toMatchObject({ rows: [], message: connectionsCopy.en.disconnected.replace('{name}', 'Test App') });
});
