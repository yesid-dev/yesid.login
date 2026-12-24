import { expect, test } from 'bun:test';
import { forgetToken, MemberSession, savedToken, saveToken, scopeOf, signInAddress, type SessionPorts } from '../login/session.ts';

function fixture(reply: () => Response | Promise<Response> = () => Response.json({}), stored: Record<string, string> = { 'login.session.a': '{"token":"site"}', 'login.session.account': '{"token":"person"}' }) {
  const map = new Map(Object.entries(stored)), calls: { path: string; init?: RequestInit }[] = [], left: string[] = [];
  const ports: SessionPorts = {
    locale: 'es', theme: () => 'light', replace: url => left.push(url),
    fetch: async (path, init) => { calls.push({ path, init }); return reply(); },
    localStorage: { getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: key => { map.delete(key); } }
  };
  return { map, calls, left, ports };
}
const who = (sites: unknown) => () => Response.json({ id: 'member', email: 'member@example.test', sites });

test('each Site and Account keeps its own token, and unreadable storage reads as signed out', () => {
  const { map, ports: { localStorage } } = fixture();
  expect(savedToken(localStorage, { site: 'a' })).toBe('site');
  expect(savedToken(localStorage, 'account')).toBe('person');
  saveToken(localStorage, { site: 'b' }, 'new');
  // The Editor reads a Site's entry in this exact shape.
  expect(JSON.parse(map.get('login.session.b')!)).toEqual({ backendName: 'github', token: 'new' });
  forgetToken(localStorage, 'account');
  expect(savedToken(localStorage, 'account')).toBe('');
  for (const broken of ['{', '{"token":5}', 'null']) { map.set('login.session.a', broken); expect(savedToken(localStorage, { site: 'a' })).toBe(''); }
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); }, removeItem() { throw Error('blocked'); } };
  expect(savedToken(blocked, 'account')).toBe('');
  expect(() => forgetToken(blocked, 'account')).not.toThrow();
  expect(() => saveToken(blocked, 'account', 'x')).toThrow();
});

test('signing in again comes back to the page it left, and an impossible Site goes to the start', () => {
  expect(scopeOf('')).toBe('account');
  for (const slug of ['account', 'admin', '../x', 'A']) expect(scopeOf(slug)).toBeUndefined();
  expect(signInAddress(scopeOf('a'), { returnTo: 'people', locale: 'fr' })).toBe('/?site=a&to=people&lang=fr');
  expect(signInAddress('account', { returnTo: 'account', locale: 'en' })).toBe('/?account=1&lang=en');
  expect(signInAddress(undefined, { returnTo: 'account', locale: 'en' })).toBe('/');
});

test('a request carries the session, language and theme; only `send` leaves the page when the session has ended', async () => {
  const { calls, left, ports } = fixture(() => new Response(null, { status: 401 }));
  const session = new MemberSession(ports, { site: 'a' }, 'settings');
  expect(session.open()).toBe(true);
  expect(await session.request('/x', { method: 'POST', body: { a: 1 }, headers: { 'X-Login-Purpose': 'security' } })).toBeInstanceOf(Response);
  expect(calls[0]!.init).toEqual({ method: 'POST', body: '{"a":1}', headers: { Authorization: 'Bearer site', 'X-Login-Language': 'es', 'X-Login-Theme': 'light', 'Content-Type': 'application/json', 'X-Login-Purpose': 'security' } });
  expect(left).toEqual([]);
  expect(await session.send('/x')).toBe('ended');
  expect(left).toEqual(['/?site=a&to=settings&lang=es']);
});

test('restoring asks once and reads every outcome', async () => {
  const restore = async (reply: () => Response | Promise<Response>, scope: 'account' | { site: string } = { site: 'a' }, stored?: Record<string, string>) => {
    const world = fixture(reply, stored), result = await new MemberSession(world.ports, scope, 'account').restore();
    return { result, calls: world.calls.map(call => call.path), left: world.left.length };
  };
  expect(await restore(who([{ slug: 'a', label: '', role: 'it' }, { slug: 'admin' }, null]))).toEqual({
    result: { kind: 'ready', id: 'member', email: 'member@example.test', sites: [{ slug: 'a', label: 'a', role: 'it' }] }, calls: ['/auth/session'], left: 0
  });
  for (const status of [401, 403]) expect(await restore(() => new Response(null, { status }))).toMatchObject({ result: { kind: 'left' }, left: 1 });
  expect(await restore(who([{ slug: 'b', label: 'B' }]))).toMatchObject({ result: { kind: 'left' }, left: 1 });
  expect(await restore(who([]), 'account')).toMatchObject({ result: { kind: 'left' }, left: 1 });
  expect(await restore(who([{ slug: 'b', label: 'B' }]), 'account')).toMatchObject({ result: { kind: 'ready' }, left: 0 });
  expect(await restore(who([]), { site: 'a' }, {})).toEqual({ result: { kind: 'left' }, calls: [], left: 1 });
  expect((await restore(() => new Response(null, { status: 429, headers: { 'X-Retry-After': '61' } }))).result).toEqual({ kind: 'rate', minutes: 2 });
  for (const reply of [() => new Response(null, { status: 503 }), () => new Response('not json'), () => Response.json(null), () => { throw Error('offline'); }]) {
    expect(await restore(reply)).toMatchObject({ result: { kind: 'failed' }, left: 0 });
  }
});
