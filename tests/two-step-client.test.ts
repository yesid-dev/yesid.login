import { expect, test } from 'bun:test';
import { accountCopy, copy } from '../login/copy.ts';
import { createController } from '../login/controller.ts';
import { createSecurityController, type SecurityState } from '../login/security-controller.ts';
import type { FetchLike, Store } from '../login/step.ts';

const memory = (seed: Record<string, string> = {}): Store => {
  const data = new Map(Object.entries(seed));
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); }, removeItem: key => { data.delete(key); } };
};
type Route = (init?: RequestInit) => Response;
const server = (routes: Record<string, Route>) => {
  const seen: { path: string; init?: RequestInit }[] = [];
  const fetch: FetchLike = async (path, init) => {
    seen.push({ path, init });
    const route = routes[(init?.method ?? 'GET') + ' ' + path];
    if (!route) throw Error('unexpected ' + (init?.method ?? 'GET') + ' ' + path);
    return route(init);
  };
  return { fetch, seen };
};
const body = (init?: RequestInit) => JSON.parse(String(init?.body ?? '{}'));
const signIn = (ports: Partial<Parameters<typeof createController>[0]> & { fetch: FetchLike }) =>
  createController({ storage: memory(), search: '', navigate: () => {}, handOver: () => ({ retry() {}, dispose() {} }), ...ports }, false, () => {});

test('T-1 and T-2: a password sign-in that owes the second step keeps the token in memory until the app code', async () => {
  const sites = Response.json([{ slug: 'a', label: 'A' }, { slug: 'b', label: 'B' }]);
  const { fetch, seen } = server({
    'POST /auth/api/sign-in/email': init => body(init).password === 'right passphrase'
      ? Response.json({}, { headers: { 'set-auth-token': 'pending.sig', 'X-Login-Second-Factor': 'required' } })
      : Response.json({ message: 'Invalid email or password' }, { status: 400 }),
    'POST /auth/second-factor': init => body(init).code === '123456' ? Response.json({ success: true }) : Response.json({}, { status: 400 }),
    'GET /auth/sites': () => sites.clone()
  });
  const controller = signIn({ fetch });
  await controller.signInWithPassword(' me@example.test ', 'wrong');
  expect(controller.state).toMatchObject({ step: 'ask', message: 'passwordInvalid' });
  expect(body(seen[0].init)).toEqual({ email: 'me@example.test', password: 'wrong' });
  await controller.signInWithPassword('me@example.test', 'right passphrase');
  expect(controller.state.step).toBe('second');
  expect(seen.some(call => call.path === '/auth/sites')).toBe(false);
  await controller.secondStep('000000');
  expect(controller.state).toMatchObject({ step: 'second', message: 'secondInvalid' });
  await controller.secondStep(' 123456 ');
  const last = seen.filter(call => call.path === '/auth/second-factor').at(-1)!;
  expect(new Headers(last.init?.headers).get('Authorization')).toBe('Bearer pending.sig');
  expect(controller.state).toMatchObject({ step: 'sites', sites: [{ slug: 'a' }, { slug: 'b' }] });
});

test('T-3: leaving the second step forgets its session, and a lapsed one returns to sign-in', async () => {
  const { fetch } = server({
    'POST /auth/api/sign-in/email-otp': () => Response.json({}, { headers: { 'set-auth-token': 'pending.sig', 'X-Login-Second-Factor': 'required' } }),
    'POST /auth/second-factor': () => Response.json({}, { status: 401 })
  });
  const controller = signIn({ fetch, now: () => 0 });
  controller.state = { ...controller.state, step: 'enter', expiresAt: 300000 };
  await controller.verify('me@example.test', '123456');
  expect(controller.state.step).toBe('second');
  await controller.secondStep('123456');
  expect(controller.state).toMatchObject({ step: 'ask', message: 'sessionEnded' });
  expect(controller.token).toBe('');
});

const account = (routes: Record<string, Route>, summary: Record<string, unknown>) => {
  const { fetch, seen } = server({ 'GET /auth/security': () => Response.json({ email: 'me@example.test', confirmedFor: 0, passkeys: [], twoStep: 'off', recoveryLeft: 0, password: false, ...summary }), ...routes });
  let state: SecurityState | undefined;
  const controller = createSecurityController({
    slug: 'a', locale: 'en', theme: () => 'dark', fetch, supported: true,
    webAuthn: { authenticate: async () => ({}) as never, register: async () => ({}) as never, cancel: () => {} },
    localStorage: memory({ 'login.session.a': JSON.stringify({ token: 'token.sig' }) }), replace: () => {}
  }, value => { state = value; });
  return { controller, seen, state: () => state! };
};

test('with two-step on, Account confirms by the app code straight away and never sends an email', async () => {
  const { controller, seen, state } = account({
    'POST /auth/security/confirm': init => body(init).code === 'abcde-fghjk' ? Response.json({ success: true, confirmedFor: 600 }) : Response.json({}, { status: 400 }),
    'POST /auth/security/two-step/recovery-codes': () => Response.json({ recoveryCodes: ['k7m2p-x9qrt'] })
  }, { twoStep: 'on', recoveryLeft: 3 });
  await controller.load();
  await controller.renewRecovery();
  expect(state().confirm).toMatchObject({ stage: 'code', pending: { kind: 'recovery' } });
  expect(await controller.confirmCode('000000')).toBe('invalid');
  expect(state().confirm?.fieldMessage).toBe(copy.en.secondInvalid);
  expect(await controller.confirmCode(' abcde-fghjk ')).toBe('confirmed');
  expect(state()).toMatchObject({ recoveryCodes: ['k7m2p-x9qrt'], message: accountCopy.en.recoveryNew, confirm: undefined });
  expect(seen.some(call => call.path.includes('send-verification-otp'))).toBe(false);
});

test('turning two-step on shows the key to scan, checks the first code, then shows the recovery codes once', async () => {
  const { controller, state } = account({
    'POST /auth/security/two-step': () => Response.json({ secret: 'ABCDEFGHIJKLMNOP', uri: 'otpauth://totp/yesid.dev:me?secret=ABCDEFGHIJKLMNOP' }),
    'POST /auth/security/two-step/confirm': init => body(init).code === '654321' ? Response.json({ recoveryCodes: ['k7m2p-x9qrt', 'q3w4e-r5t6y'] }) : Response.json({}, { status: 400 })
  }, { confirmedFor: 300 });
  await controller.load();
  await controller.startTwoStep();
  expect(state().setup).toMatchObject({ secret: 'ABCDEFGHIJKLMNOP' });
  expect(await controller.finishSetup('111111')).toBe('invalid');
  expect(await controller.finishSetup('654 321')).toBe('done');
  expect(state()).toMatchObject({ setup: undefined, recoveryCodes: ['k7m2p-x9qrt', 'q3w4e-r5t6y'], message: accountCopy.en.twoStepOn });
  controller.dismissRecovery();
  expect(state().recoveryCodes).toBeUndefined();
});

test('a password is checked for length first, then the server’s breach refusal is explained', async () => {
  const { controller, seen, state } = account({
    'PUT /auth/security/password': init => body(init).password === 'breached passphrase' ? Response.json({}, { status: 422 }) : Response.json({ success: true })
  }, { confirmedFor: 300 });
  await controller.load();
  await controller.setPassword('short');
  expect(state().passwordMessage).toBe(accountCopy.en.passwordLength);
  expect(seen.some(call => call.path === '/auth/security/password')).toBe(false);
  await controller.setPassword('breached passphrase');
  expect(state().passwordMessage).toBe(accountCopy.en.passwordBreached);
  await controller.setPassword('a sound long passphrase');
  expect(state()).toMatchObject({ passwordMessage: '', message: accountCopy.en.passwordSaved });
});
