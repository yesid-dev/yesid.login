import { expect, test } from 'bun:test';
import { accountCopy, copy } from '../login/copy.ts';
import { createController, type State } from '../login/controller.ts';
import { addPasskey, passkeySignIn, type WebAuthnPort } from '../login/passkey.ts';
import { createSecurityController, type SecurityState } from '../login/security-controller.ts';
import type { FetchLike, Store } from '../login/step.ts';

const memory = (seed: Record<string, string> = {}): Store => {
  const data = new Map(Object.entries(seed));
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); }, removeItem: key => { data.delete(key); } };
};
const webAuthn = (fail?: unknown): WebAuthnPort & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    authenticate: async options => { calls.push('authenticate' + (options.useBrowserAutofill ? ':autofill' : '')); if (fail) throw fail; return { id: 'cred' } as never; },
    register: async () => { calls.push('register'); if (fail) throw fail; return { id: 'cred' } as never; },
    cancel: () => { calls.push('cancel'); }
  };
};
type Route = (init?: RequestInit) => Response;
const server = (routes: Record<string, Route>) => {
  const seen: { path: string; init?: RequestInit }[] = [];
  const fetch: FetchLike = async (path, init) => {
    seen.push({ path, init });
    const route = routes[(init?.method ?? 'GET') + ' ' + path];
    if (!route) throw Error('unexpected ' + path);
    return route(init);
  };
  return { fetch, seen };
};
const challenge = (body: unknown = { challenge: 'c' }) => () => Response.json(body, { headers: { 'X-Login-Challenge': 'signed.value' } });

test('a passkey sign-in sends the challenge back in the header and returns the session token', async () => {
  const { fetch, seen } = server({
    'GET /auth/api/passkey/generate-authenticate-options': challenge(),
    'POST /auth/api/passkey/verify-authentication': () => Response.json({ success: true }, { headers: { 'set-auth-token': 'token.sig' } })
  });
  expect(await passkeySignIn(fetch, webAuthn())).toEqual({ token: 'token.sig' });
  expect(new Headers(seen[1].init?.headers).get('X-Login-Challenge')).toBe('signed.value');
  expect(JSON.parse(String(seen[1].init?.body))).toEqual({ response: { id: 'cred' } });
});

test('closing the passkey prompt is not an error, and each refusal maps to one outcome', async () => {
  const verify = (status: number) => server({
    'GET /auth/api/passkey/generate-authenticate-options': challenge(),
    'POST /auth/api/passkey/verify-authentication': () => Response.json({}, { status })
  }).fetch;
  const notAllowed = Object.assign(Error('closed'), { code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY', cause: { name: 'NotAllowedError' } });
  expect(await passkeySignIn(verify(200), webAuthn(notAllowed))).toBe('cancelled');
  expect(await passkeySignIn(verify(200), webAuthn({ code: 'ERROR_CEREMONY_ABORTED' }))).toBe('cancelled');
  expect(await passkeySignIn(verify(200), webAuthn(Error('broken')))).toBe('failed');
  expect(await passkeySignIn(verify(400), webAuthn())).toBe('refused');
  expect(await passkeySignIn(verify(429), webAuthn())).toBe('rate');
  expect(await passkeySignIn(verify(502), webAuthn())).toBe('failed');
  // An autofill that cannot even start was never the person's request, so it stays silent.
  const options = (status: number) => server({ 'GET /auth/api/passkey/generate-authenticate-options': () => Response.json({}, { status }) }).fetch;
  expect(await passkeySignIn(options(429), webAuthn())).toBe('rate');
  expect(await passkeySignIn(options(429), webAuthn(), true)).toBe('cancelled');
  expect(await passkeySignIn(options(500), webAuthn(), true)).toBe('cancelled');
});

test('P-1: a passkey goes straight to the Site choice, and a closed prompt changes nothing', async () => {
  const states: State[] = [];
  const { fetch } = server({ 'GET /auth/sites': () => Response.json([{ slug: 'a', label: 'A' }, { slug: 'b', label: 'B' }]) });
  const controller = createController({ fetch, storage: memory(), search: '', navigate: () => {}, handOver: () => ({ retry() {}, dispose() {} }) }, false, state => states.push(state));
  await controller.usePasskey(async () => 'cancelled');
  expect(controller.state).toMatchObject({ step: 'ask', busy: false, message: undefined });
  await controller.usePasskey(async () => 'refused');
  expect(controller.state.message).toBe('passkeyRefused');
  await controller.usePasskey(async () => ({ token: 'token.sig' }));
  expect(controller.state).toMatchObject({ step: 'sites', sites: [{ slug: 'a' }, { slug: 'b' }] });
  // The autofill ceremony waits in the background and never disables the form.
  states.length = 0;
  await controller.usePasskey(async () => 'cancelled', true);
  expect(states.some(state => state.busy)).toBe(false);
  // A background ceremony that fails without the person's choice never replaces the page's message.
  controller.state = { ...controller.state, message: 'sendError' };
  for (const outcome of ['failed', 'rate'] as const) await controller.usePasskey(async () => outcome, true);
  expect(controller.state.message).toBe('sendError');
  await controller.usePasskey(async () => 'refused', true);
  expect(controller.state.message).toBe('passkeyRefused');
});

test('adding a passkey reads the server’s refusals', async () => {
  const add = (options: Route, verify: Route = () => Response.json({ success: true })) => addPasskey(server({
    'GET /auth/api/passkey/generate-register-options': options, 'POST /auth/api/passkey/verify-registration': verify
  }).fetch, webAuthn(), { Authorization: 'Bearer token.sig' });
  expect(await add(challenge())).toBe('added');
  expect(await add(() => Response.json({}, { status: 403 }))).toBe('confirm');
  expect(await add(() => Response.json({}, { status: 409 }))).toBe('limit');
  expect(await add(() => Response.json({}, { status: 401 }))).toBe('signIn');
  expect(await add(challenge(), () => Response.json({}, { status: 400 }))).toBe('failed');
});

test('Account asks for a confirmation code first, then adds the passkey it was asked for', async () => {
  let confirmed = false;
  const { fetch, seen } = server({
    'GET /auth/security': () => Response.json({ email: 'me@example.test', confirmedFor: confirmed ? 600 : 0, passkeys: confirmed ? [{ id: 'p', name: null, createdAt: '2026-12-15T00:00:00.000Z', backedUp: true }] : [] }),
    'POST /auth/api/email-otp/send-verification-otp': () => Response.json({ success: true }),
    'POST /auth/security/confirm': init => JSON.parse(String(init?.body)).code === '123456' ? (confirmed = true, Response.json({ success: true, confirmedFor: 600 })) : Response.json({ message: 'Invalid or expired code' }, { status: 400 }),
    'GET /auth/api/passkey/generate-register-options': () => confirmed ? challenge()() : Response.json({}, { status: 403 }),
    'POST /auth/api/passkey/verify-registration': () => Response.json({ success: true })
  });
  const port = webAuthn();
  let state: SecurityState | undefined;
  const controller = createSecurityController({
    slug: 'a', locale: 'en', theme: () => 'dark', fetch, webAuthn: port, supported: true,
    localStorage: memory({ 'login.session.a': JSON.stringify({ token: 'token.sig' }) }), replace: () => {}
  }, value => { state = value; });
  await controller.load();
  await controller.add();
  expect(state?.confirm).toMatchObject({ stage: 'send', pending: { kind: 'add' } });
  expect(port.calls).toEqual([]);
  expect(await controller.sendCode()).toBe(true);
  const sent = seen.find(call => call.path === '/auth/api/email-otp/send-verification-otp')!;
  expect(new Headers(sent.init?.headers).get('X-Login-Purpose')).toBe('security');
  expect(state?.message).toBe(accountCopy.en.confirmSent.replace('{email}', 'me@example.test'));
  expect(await controller.confirmCode('12 34 5')).toBe('invalid');
  expect(state?.confirm?.fieldMessage).toBe(copy.en.format);
  expect(await controller.confirmCode('000000')).toBe('invalid');
  expect(state?.confirm?.fieldMessage).toBe(copy.en.invalid);
  expect(await controller.confirmCode('123 456')).toBe('confirmed');
  expect(port.calls).toEqual(['register']);
  expect(state).toMatchObject({ confirm: undefined, busy: false, message: accountCopy.en.passkeyAdded, passkeys: [{ id: 'p' }] });
});
