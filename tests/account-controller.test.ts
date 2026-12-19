import { expect, test } from 'bun:test';
import { accountCopy, copy, type Locale } from '../login/copy.ts';
import { createAccountController, type AccountPorts, type AccountState } from '../login/account-controller.ts';
import type { FetchLike } from '../login/step.ts';

function createStore(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return { map, store: { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } } };
}

function fixture(options: { slug?: string; locale?: Locale; local?: Record<string, string>; session?: Record<string, string>; fetch?: FetchLike; now?: () => number; onExpire?: () => void } = {}) {
  const local = createStore(options.local ?? { 'login.session.example': JSON.stringify({ token: 'account-token' }) });
  const session = createStore(options.session ?? {});
  const replacements: string[] = []; let state!: AccountState;
  const ports: AccountPorts = {
    slug: options.slug ?? 'example', locale: options.locale ?? 'en', theme: () => 'dark',
    fetch: options.fetch ?? (async () => Response.json({ success: true })),
    localStorage: local.store, sessionStorage: session.store, replace: url => replacements.push(url), now: options.now, onExpire: options.onExpire
  };
  const controller = createAccountController(ports, value => { state = value; });
  state = controller.state;
  return { controller, ports, local: local.map, session: session.map, replacements, get state() { return state; } };
}

function restoredFetch(overrides: { sessionStatus?: number; accessStatus?: number; sitesStatus?: number; sites?: unknown; otp?: (url: string, body: Record<string, unknown>) => Promise<Response> | Response } = {}) {
  const calls: string[] = [];
  const fn: FetchLike = async (url, init) => {
    calls.push(url);
    if (url === '/auth/api/get-session') return Response.json({ session: {}, user: { id: 'account-user', email: 'current@example.test' } }, { status: overrides.sessionStatus ?? 200 });
    if (url === '/account') return Response.json({}, { status: overrides.accessStatus ?? 200 });
    if (url === '/auth/sites') return Response.json(overrides.sites ?? [{ slug: 'example', label: 'Example' }], { status: overrides.sitesStatus ?? 200 });
    if (url.startsWith('/auth/api/email-otp/') && overrides.otp) return overrides.otp(url, JSON.parse(String(init?.body ?? '{}')));
    return Response.json({ success: true });
  };
  return { calls, fetch: fn };
}

test('A-1 restores in parallel, enables form, and redirects on invalid slug, missing token or 401/403', async () => {
  const net = restoredFetch(), f = fixture({ fetch: net.fetch });
  await f.controller.restore();
  expect(net.calls).toEqual(['/auth/api/get-session', '/account', '/auth/sites']);
  expect(f.state).toMatchObject({ restored: true, currentEmail: 'current@example.test' });
  for (const [opts, target] of [
    [{ slug: 'admin' }, '/'],
    [{ slug: '', local: {} }, '/?account=1&lang=en'],
    [{ local: {} }, '/?site=example'],
    [{ fetch: restoredFetch({ accessStatus: 401 }).fetch }, '/?site=example'],
    [{ fetch: restoredFetch({ accessStatus: 403 }).fetch }, '/?site=example']
  ] as const) {
    const c = fixture(opts); await c.controller.restore(); expect(c.replacements).toEqual([target]);
  }
  const retryable = fixture({ fetch: restoredFetch({ sessionStatus: 503 }).fetch });
  await retryable.controller.restore();
  expect(retryable.state).toMatchObject({ restored: false, restoreFailed: true, message: accountCopy.en.loadFailed });
});

test('standalone /account without ?site= uses login.session.account, lists all sites, and signs out cleanly', async () => {
  const calls: string[] = [];
  const f = fixture({
    slug: '',
    local: { 'login.session.account': JSON.stringify({ token: 'acct-token' }) },
    fetch: async (url, init) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/auth/api/get-session') return Response.json({ session: {}, user: { id: 'account-user', email: 'current@example.test' } });
      if (url === '/account') return Response.json({});
      if (url === '/auth/sites') return Response.json([{ slug: 'a', label: 'Alpha', role: 'owner' }, { slug: 'b', label: 'Beta', role: 'employee' }]);
      return Response.json({ success: true });
    }
  });
  await f.controller.restore();
  expect(f.state).toMatchObject({ restored: true, currentEmail: 'current@example.test', canManagePeople: false });
  expect(f.state.sites.map(site => site.slug)).toEqual(['a', 'b']);
  f.controller.setEmail('next@example.test');
  expect(JSON.parse(f.session.get('login.account.account')!).stage).toBe('address');
  await f.controller.signOut();
  expect(calls.at(-1)).toBe('POST /auth/api/sign-out');
  expect(f.local.has('login.session.account')).toBe(false);
  expect(f.session.has('login.account.account')).toBe(false);
  expect(f.replacements).toEqual(['/?lang=en']);
});

test('canManagePeople reflects owner and it roles only, and fails soft when omitted', async () => {
  for (const [role, expected] of [['owner', true], ['it', true], ['employee', false], [undefined, false]] as const) {
    const site = role ? { slug: 'example', label: 'Example', role } : { slug: 'example', label: 'Example' };
    const f = fixture({ fetch: restoredFetch({ sites: [site] }).fetch });
    await f.controller.restore();
    expect(f.state.canManagePeople).toBe(expected);
  }
});

for (const locale of ['en', 'fr', 'es'] as const) {
  test(`A-2..A-5 full email change, paste rules, and failures in ${locale}`, async () => {
    let status = 200, lost = false, waitHeader = false; const otps: string[] = [];
    const net = restoredFetch({
      otp: (_url, body) => {
        if (typeof body.otp === 'string') otps.push(body.otp);
        if (lost) throw Error('offline');
        return Response.json({ success: true }, { status, headers: status === 429 && waitHeader ? { 'X-Retry-After': '61' } : {} });
      }
    });
    const f = fixture({ locale, fetch: net.fetch });
    await f.controller.restore();
    f.controller.setEmail('new@example.test');
    expect(JSON.parse(f.session.get('login.account.example')!).stage).toBe('address');
    status = 500; await f.controller.submit(''); expect(f.state.message).toBe(accountCopy[locale].sendFailed);
    status = 429; waitHeader = true; await f.controller.submit(''); expect(f.state.message).toContain('2');
    status = 200; waitHeader = false;
    expect(await f.controller.submit('')).toBe('clear-code');
    expect(f.state).toMatchObject({ step: 'current', message: accountCopy[locale].sentCurrent });
    expect(await f.controller.submit('code:123456')).toBe('code-error');
    expect(f.state.fieldMessage).toBe(copy[locale].format); expect(otps).toHaveLength(0);
    status = 400; expect(await f.controller.submit(' 000–123 ')).toBe('code-error');
    expect(otps).toEqual(['000123']); expect(f.state.fieldMessage).toBe(copy[locale].invalid);
    status = 200; expect(await f.controller.submit('123 456')).toBe('clear-code');
    expect(f.state).toMatchObject({ step: 'enter', message: accountCopy[locale].sent });
    lost = true; expect(await f.controller.submit('123456')).toBe('lost');
    expect(f.state).toMatchObject({ lostChange: true, message: accountCopy[locale].lost });
    lost = false;
    const done = fixture({ locale, fetch: net.fetch });
    await done.controller.restore(); done.controller.setEmail('new@example.test');
    await done.controller.submit(''); await done.controller.submit('123456');
    expect(await done.controller.submit('654321')).toBe('done');
    expect(done.state.step).toBe('done'); expect(done.local.has('login.session.example')).toBe(false); expect(done.session.has('login.account.example')).toBe(false);
    f.controller.dispose(); done.controller.dispose();
  });
}

test('A-6..A-9 resend, start again, deadline expiry, wrong user discard, blocked storage, and 401', async () => {
  let now = 10_000, status = 200, expiredEvents = 0; const ops: string[] = [];
  const net = restoredFetch({ otp: url => { ops.push(url.split('/').pop()!); return Response.json({ success: true }, { status }); } });
  const f = fixture({ fetch: net.fetch, now: () => now, onExpire: () => { expiredEvents++; } });
  await f.controller.restore(); f.controller.setEmail('new@example.test'); await f.controller.submit('');
  now += 1000; expect(await f.controller.requestAnother()).toBe('sent'); expect(ops.at(-1)).toBe('send-verification-otp');
  now += 300_000; expect(await f.controller.submit('123456')).toBe('none');
  expect(f.state.expired).toBe(true); expect(expiredEvents).toBe(1);
  expect(await f.controller.requestAnother()).toBe('sent'); expect(f.state.expired).toBe(false);
  await f.controller.submit('123456'); expect(f.state.step).toBe('enter');
  expect(await f.controller.requestAnother()).toBe('restarted');
  expect(f.state).toMatchObject({ step: 'ask', email: 'new@example.test', message: accountCopy.en.again });
  status = 401; await f.controller.submit('');
  expect(f.session.has('login.account.example')).toBe(false); expect(f.replacements).toEqual(['/?site=example']);

  const wrongUser = fixture({ fetch: net.fetch, now: () => now, session: { 'login.account.example': JSON.stringify({ userId: 'other', stage: 'current', newEmail: 'x@example.test', sentAt: now, expiresAt: now + 300_000 }) } });
  await wrongUser.controller.restore(); expect(wrongUser.state.email).toBe(''); expect(wrongUser.session.size).toBe(0);

  status = 200;
  const blocked = fixture({ fetch: net.fetch, now: () => now });
  blocked.ports.sessionStorage = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); }, removeItem() { throw Error('blocked'); } };
  await blocked.controller.restore(); blocked.controller.setEmail('new@example.test');
  expect(blocked.state.storageWarning).toBe(true);
  await blocked.controller.submit(''); await blocked.controller.submit('123456');
  expect(await blocked.controller.submit('123456')).toBe('done');
  f.controller.dispose(); wrongUser.controller.dispose(); blocked.controller.dispose();
});
