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
  createController({ storage: memory(), sessionStorage: memory(), search: '', navigate: () => {}, handOver: () => ({ retry() {}, dispose() {} }), ...ports }, false, () => {});

test('M-1 and M-2: SMS sign-in validates format, sends neutral request, handles refusal and second step, and never writes phone to storage', async () => {
  const session = memory();
  let now = 10_000;
  const { fetch, seen } = server({
    'POST /auth/sms/send': () => Response.json({ success: true }),
    'POST /auth/sms/sign-in': init => body(init).code === '123456'
      ? Response.json({ success: true }, { headers: { 'set-auth-token': 'sms.sig', 'X-Login-Second-Factor': 'required' } })
      : Response.json({ message: 'Invalid or expired code' }, { status: 400 }),
    'POST /auth/second-factor': () => Response.json({ success: true }),
    'GET /auth/sites': () => Response.json([{ slug: 'a', label: 'A' }, { slug: 'b', label: 'B' }])
  });
  const controller = signIn({ fetch, sessionStorage: session, now: () => now });

  // Invalid phone never leaves the browser.
  expect(await controller.sendSms('+447700900123', 'en')).toBe(false);
  expect(controller.state.message).toBe('phoneInvalid');
  expect(seen).toHaveLength(0);

  // Valid +1 phone normalizes and moves to enter without saving to sessionStorage.
  expect(await controller.sendSms('(514) 555-0123', 'fr')).toBe(true);
  expect(controller.state).toMatchObject({ step: 'enter', channel: 'sms', phone: '+15145550123', message: 'smsNeutral' });
  expect(body(seen[0]!.init)).toEqual({ phone: '+15145550123' });
  expect(new Headers(seen[0]!.init?.headers).get('X-Login-Language')).toBe('fr');
  expect(session.getItem('login.pending')).toBeNull();

  // Bad code format stays local.
  await controller.verifySms('+15145550123', '12a456');
  expect(controller.state.message).toBe('smsFormat');
  expect(seen).toHaveLength(1);

  // Refused code shows neutral smsInvalid.
  await controller.verifySms('+15145550123', '000 000');
  expect(controller.state).toMatchObject({ step: 'enter', channel: 'sms', message: 'smsInvalid' });

  // Valid code with second factor goes to second step, then sites.
  await controller.verifySms('(514) 555-0123', '123 456');
  expect(controller.state.step).toBe('second');
  await controller.secondStep('654321');
  expect(controller.state).toMatchObject({ step: 'sites', sites: [{ slug: 'a' }, { slug: 'b' }] });
  controller.dispose();
});

test('M-3: SMS resend, rate limit (S-12) and expiry work as on email sign-in', async () => {
  let now = 5_000;
  let calls = 0;
  const { fetch } = server({
    'POST /auth/sms/send': () => ++calls === 2
      ? new Response(null, { status: 429, headers: { 'X-Retry-After': '120' } })
      : Response.json({ success: true })
  });
  const controller = signIn({ fetch, now: () => now });
  expect(await controller.sendSms('514-555-0123', 'en')).toBe(true);
  expect(await controller.sendSms('514-555-0123', 'en', true)).toBe(false);
  expect(controller.state).toMatchObject({ step: 'enter', message: 'rate', retryMinutes: 2 });

  now += 300_000;
  await controller.verifySms('+15145550123', '123456');
  expect(controller.state.expired).toBe(true);
  expect(await controller.sendSms('+15145550123', 'en', true)).toBe(true);
  expect(controller.state).toMatchObject({ expired: false, message: 'smsResent' });
  controller.dispose();
});

const account = (routes: Record<string, Route>, summary: Record<string, unknown>) => {
  let currentSummary = { email: 'me@example.test', confirmedFor: 0, passkeys: [], twoStep: 'off', recoveryLeft: 0, password: false, sms: true, phone: null as string | null, ...summary };
  const { fetch, seen } = server({ 'GET /auth/security': () => Response.json(currentSummary), ...routes });
  let state: SecurityState | undefined;
  const controller = createSecurityController({
    slug: 'a', locale: 'en', theme: () => 'dark', fetch, supported: true,
    webAuthn: { authenticate: async () => ({}) as never, register: async () => ({}) as never, cancel: () => {} },
    localStorage: memory({ 'login.session.a': JSON.stringify({ token: 'token.sig' }) }), replace: () => {}
  }, value => { state = value; });
  return { controller, seen, state: () => state!, setSummary: (next: Partial<typeof currentSummary>) => { currentSummary = { ...currentSummary, ...next }; } };
};

test('Account Phone section gates on sms flag, requires Confirmation, enrolls, confirms and removes even when sms is off', async () => {
  const off = account({
    'DELETE /auth/security/phone': () => {
      off.setSummary({ phone: null });
      return Response.json({ success: true });
    }
  }, { sms: false, phone: '+1 ••• ••• ••23', confirmedFor: 600 });
  await off.controller.load();
  expect(off.state().sms).toBe(false);
  expect(off.state().phone).toBe('+1 ••• ••• ••23');
  await off.controller.sendPhoneCode('5145550123');
  expect(off.seen.filter(c => c.path.includes('/phone'))).toHaveLength(0);
  // M-4: a phone saved before SMS was turned off can still be removed.
  await off.controller.removePhone();
  expect(off.seen.some(c => c.path === '/auth/security/phone' && c.init?.method === 'DELETE')).toBe(true);
  expect(off.state()).toMatchObject({ phone: null, message: accountCopy.en.phoneRemoved });

  const flow = account({
    'POST /auth/security/confirm': () => Response.json({ success: true, confirmedFor: 600 }),
    'POST /auth/security/phone': () => Response.json({ success: true }),
    'POST /auth/security/phone/confirm': init => {
      if (body(init).code !== '123456') return Response.json({ message: 'Invalid or expired code' }, { status: 400 });
      flow.setSummary({ phone: '+1 ••• ••• ••23' });
      return Response.json({ success: true, phone: '+1 ••• ••• ••23' });
    },
    'DELETE /auth/security/phone': () => {
      flow.setSummary({ phone: null });
      return Response.json({ success: true });
    }
  }, { confirmedFor: 0 });

  await flow.controller.load();
  expect(flow.state()).toMatchObject({ sms: true, phone: null });

  // Invalid phone stays local without triggering Confirmation.
  await flow.controller.sendPhoneCode('not-a-phone');
  expect(flow.state().phoneMessage).toBe(copy.en.phoneInvalid);
  expect(flow.state().confirm).toBeUndefined();

  // Valid phone asks for Confirmation first, then sends enrollment code.
  await flow.controller.sendPhoneCode('(514) 555-0123');
  expect(flow.state().confirm).toMatchObject({ stage: 'send', pending: { kind: 'phoneSend', phone: '+15145550123' } });
  // Simulate Confirmation stage advancing to code and confirming.
  flow.controller.state.confirm!.stage = 'code';
  expect(await flow.controller.confirmCode('654321')).toBe('confirmed');
  expect(flow.state().phoneSetup).toEqual({ fieldMessage: '', codeAttempt: 0 });
  expect(flow.state().message).toBe(accountCopy.en.phoneCodeLead);

  // Wrong code keeps setup open; right code saves and refreshes masked phone.
  expect(await flow.controller.confirmPhone('000000')).toBe('invalid');
  expect(flow.state().phoneSetup?.fieldMessage).toBe(copy.en.smsInvalid);
  expect(await flow.controller.confirmPhone('123 456')).toBe('done');
  expect(flow.state()).toMatchObject({ phoneSetup: undefined, phone: '+1 ••• ••• ••23', message: accountCopy.en.phoneSaved });

  // Remove uses existing live Confirmation and clears phone.
  await flow.controller.removePhone();
  expect(flow.state()).toMatchObject({ phone: null, message: accountCopy.en.phoneRemoved });
});

test('FR, EN and ES SMS copy stays in step with opt-in disclosures and no em dashes', () => {
  for (const locale of ['fr', 'en', 'es'] as const) {
    expect(JSON.stringify(copy[locale])).not.toContain('\u2014');
    expect(JSON.stringify(accountCopy[locale])).not.toContain('\u2014');
    expect(accountCopy[locale].phoneConsent).toContain('yesid.dev (login.yesid.dev)');
    expect(accountCopy[locale].phoneDisclosure).toContain('STOP');
    expect(accountCopy[locale].phoneDisclosure).toContain('ARRET');
    expect(accountCopy[locale].phoneDisclosure).toContain('HELP');
  }
});
