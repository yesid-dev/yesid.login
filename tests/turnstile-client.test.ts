import { expect, test } from 'bun:test';
import { copy } from '../login/copy.ts';
import { createController } from '../login/controller.ts';
import type { FetchLike, Store } from '../login/step.ts';
import { createBrowserTurnstile, TURNSTILE_ACTIONS as CLIENT_ACTIONS, TURNSTILE_HEADER as CLIENT_HEADER, type TurnstilePort, type TurnstileTokenOutcome, type TurnstileWidgetApi } from '../login/turnstile.ts';
import { TURNSTILE_ACTIONS, TURNSTILE_HEADER, type TurnstileAction } from '../src/auth/internal/turnstile.ts';

const TEST_SITE_KEY = '1x00000000000000000000BB';

test('the sign-in client sends exactly the header and actions the Worker checks', () => {
  expect(CLIENT_HEADER).toBe(TURNSTILE_HEADER);
  expect(CLIENT_ACTIONS).toEqual(TURNSTILE_ACTIONS);
});
const TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

const memory = (seed: Record<string, string> = {}): Store => {
  const data = new Map(Object.entries(seed));
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); }
  };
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

const signIn = (ports: Partial<Parameters<typeof createController>[0]> & { fetch: FetchLike }) =>
  createController({
    storage: memory(),
    sessionStorage: memory(),
    search: '',
    navigate: () => {},
    handOver: () => ({ retry() {}, dispose() {} }),
    ...ports
  }, false, () => {});

test('controller attaches fresh per-action Turnstile tokens, resets after every submit, and never gates checks or passkeys', async () => {
  const requested: TurnstileAction[] = [];
  let resets = 0;
  let seq = 0;
  const turnstile: TurnstilePort = {
    async token(action) {
      requested.push(action);
      return { ok: true, token: `${TEST_TOKEN}.${++seq}` };
    },
    reset() { resets += 1; }
  };

  const { fetch, seen } = server({
    'POST /auth/api/email-otp/send-verification-otp': () => Response.json({ success: true }),
    'POST /auth/api/sign-in/email-otp': () => Response.json({}, { headers: { 'set-auth-token': 'code.sig', 'X-Login-Second-Factor': 'required' } }),
    'POST /auth/api/sign-in/email': () => Response.json({}, { headers: { 'set-auth-token': 'pw.sig' } }),
    'POST /auth/sms/send': () => Response.json({ success: true }),
    'POST /auth/sms/sign-in': () => Response.json({ success: true }, { headers: { 'set-auth-token': 'sms.sig' } }),
    'POST /auth/second-factor': () => Response.json({ success: true }),
    'GET /auth/sites': () => Response.json([{ slug: 'a', label: 'A' }, { slug: 'b', label: 'B' }])
  });

  const controller = signIn({ fetch, turnstile, now: () => 10_000 });

  // 1. Email code send + resend each request a fresh sign-in-email token and reset after submit.
  expect(await controller.send('member@example.test', 'en')).toBe(true);
  expect(await controller.send('member@example.test', 'en', 'dark', true)).toBe(true);
  expect(requested).toEqual([TURNSTILE_ACTIONS.emailCode, TURNSTILE_ACTIONS.emailCode]);
  expect(resets).toBe(2);
  expect(new Headers(seen[0]!.init?.headers).get(TURNSTILE_HEADER)).toBe(`${TEST_TOKEN}.1`);
  expect(new Headers(seen[1]!.init?.headers).get(TURNSTILE_HEADER)).toBe(`${TEST_TOKEN}.2`);

  // Email code verify and second step do NOT call Turnstile.
  await controller.verify('member@example.test', '123456');
  await controller.secondStep('654321');
  expect(requested).toHaveLength(2);
  expect(new Headers(seen[2]!.init?.headers).get(TURNSTILE_HEADER)).toBeNull();
  expect(new Headers(seen[3]!.init?.headers).get(TURNSTILE_HEADER)).toBeNull();

  // 2. Password sign-in requests sign-in-password and resets.
  await controller.signInWithPassword('member@example.test', 'correct horse battery staple');
  expect(requested.at(-1)).toBe(TURNSTILE_ACTIONS.password);
  expect(resets).toBe(3);
  const pwCall = seen.find(call => call.path === '/auth/api/sign-in/email')!;
  expect(new Headers(pwCall.init?.headers).get(TURNSTILE_HEADER)).toBe(`${TEST_TOKEN}.3`);

  // 3. Invalid phone stays local without invoking Turnstile; valid phone requests sign-in-sms.
  expect(await controller.sendSms('+447700900123', 'en')).toBe(false);
  expect(requested).toHaveLength(3);
  expect(await controller.sendSms('514-555-0123', 'en')).toBe(true);
  expect(requested.at(-1)).toBe(TURNSTILE_ACTIONS.smsCode);
  expect(resets).toBe(4);
  const smsSendCall = seen.find(call => call.path === '/auth/sms/send')!;
  expect(new Headers(smsSendCall.init?.headers).get(TURNSTILE_HEADER)).toBe(`${TEST_TOKEN}.4`);

  // SMS code verify and passkey do NOT call Turnstile.
  await controller.verifySms('+15145550123', '123456');
  await controller.usePasskey(async () => 'cancelled');
  expect(requested).toHaveLength(4);
  const smsVerifyCall = seen.find(call => call.path === '/auth/sms/sign-in')!;
  expect(new Headers(smsVerifyCall.init?.headers).get(TURNSTILE_HEADER)).toBeNull();
  controller.dispose();
});

test('controller surfaces neutral retry messages on Turnstile load failure, challenge failure and server 403', async () => {
  let outcome: TurnstileTokenOutcome = { ok: false, reason: 'load' };
  let resets = 0;
  const turnstile: TurnstilePort = {
    async token() { return outcome; },
    reset() { resets += 1; }
  };
  const { fetch, seen } = server({
    'POST /auth/api/email-otp/send-verification-otp': () => Response.json({ message: 'Verification failed' }, { status: 403 }),
    'POST /auth/api/sign-in/email': () => Response.json({ message: 'Verification failed' }, { status: 403 }),
    'POST /auth/sms/send': () => Response.json({ message: 'Verification failed' }, { status: 403 })
  });
  const controller = signIn({ fetch, turnstile });

  // Script load failure: no request leaves the browser.
  expect(await controller.send('member@example.test', 'en')).toBe(false);
  expect(controller.state).toMatchObject({ step: 'ask', message: 'turnstileLoad', busy: false });
  expect(seen).toHaveLength(0);

  // Challenge failure: no request leaves the browser.
  outcome = { ok: false, reason: 'failed' };
  await controller.signInWithPassword('member@example.test', 'correct horse battery staple');
  expect(controller.state).toMatchObject({ step: 'ask', message: 'turnstileFailed', busy: false });
  expect(seen).toHaveLength(0);

  // Server 403 refusal resets the widget and shows turnstileFailed on all three protected actions.
  outcome = { ok: true, token: TEST_TOKEN };
  expect(await controller.send('member@example.test', 'en')).toBe(false);
  expect(controller.state).toMatchObject({ step: 'ask', message: 'turnstileFailed' });
  await controller.signInWithPassword('member@example.test', 'correct horse battery staple');
  expect(controller.state).toMatchObject({ step: 'ask', message: 'turnstileFailed' });
  expect(await controller.sendSms('514-555-0123', 'en')).toBe(false);
  expect(controller.state).toMatchObject({ step: 'ask', message: 'turnstileFailed' });
  expect(resets).toBe(3);
  controller.dispose();
});

test('createBrowserTurnstile uses interaction-only explicit execution, tracks interactivity, resets and retries script loads', async () => {
  const hostA = {} as HTMLElement;
  const hostB = {} as HTMLElement;
  let currentHost: HTMLElement | null = hostA;
  const interactiveEvents: boolean[] = [];
  const renders: { host: HTMLElement; options: Record<string, unknown> }[] = [];
  const executed: string[] = [];
  const resets: string[] = [];
  const removed: string[] = [];
  let loadAttempts = 0;
  let forceFlags: boolean[] = [];
  let mode: 'pass' | 'interactive' | 'error' = 'pass';

  const fakeApi: TurnstileWidgetApi = {
    render(host, options) {
      renders.push({ host, options });
      return `widget-${renders.length}`;
    },
    execute(id) {
      executed.push(String(id));
      const latest = renders.at(-1)!.options;
      if (mode === 'error') {
        (latest['error-callback'] as () => void)();
        return;
      }
      if (mode === 'interactive') {
        (latest['before-interactive-callback'] as () => void)();
        (latest['after-interactive-callback'] as () => void)();
      }
      (latest.callback as (token: string) => void)(`${TEST_TOKEN}.${executed.length}`);
    },
    reset(id) { resets.push(String(id)); },
    remove(id) { removed.push(String(id)); }
  };

  const widget = createBrowserTurnstile({
    siteKey: TEST_SITE_KEY,
    locale: 'fr',
    getHost: () => currentHost,
    getTheme: () => 'dark',
    onInteractive: visible => interactiveEvents.push(visible),
    loadApi: async forceReload => {
      loadAttempts += 1;
      forceFlags.push(forceReload);
      if (loadAttempts === 1) throw new Error('blocked');
      return fakeApi;
    }
  });

  // First load fails -> clear 'load' reason, and next call retries with forceReload = true.
  expect(await widget.token(TURNSTILE_ACTIONS.emailCode)).toEqual({ ok: false, reason: 'load' });
  expect(forceFlags).toEqual([false]);

  // Retry succeeds with interaction-only + execute + explicit action.
  expect(await widget.token(TURNSTILE_ACTIONS.emailCode)).toEqual({ ok: true, token: `${TEST_TOKEN}.1` });
  expect(forceFlags).toEqual([false, true]);
  expect(renders[0]!.options).toMatchObject({
    sitekey: TEST_SITE_KEY,
    action: TURNSTILE_ACTIONS.emailCode,
    language: 'fr',
    theme: 'dark',
    appearance: 'interaction-only',
    execution: 'execute'
  });

  // Reset + same action/host reuses the single widget without re-rendering.
  widget.reset();
  mode = 'interactive';
  expect(await widget.token(TURNSTILE_ACTIONS.emailCode)).toEqual({ ok: true, token: `${TEST_TOKEN}.2` });
  expect(renders).toHaveLength(1);
  expect(resets).toEqual(['widget-1']);
  expect(interactiveEvents).toContain(true);
  expect(interactiveEvents.at(-1)).toBe(false);

  // Changing action removes old widget and renders with the new action.
  mode = 'pass';
  expect(await widget.token(TURNSTILE_ACTIONS.password)).toEqual({ ok: true, token: `${TEST_TOKEN}.3` });
  expect(removed).toEqual(['widget-1']);
  expect(renders).toHaveLength(2);
  expect(renders[1]!.options.action).toBe(TURNSTILE_ACTIONS.password);

  // Changing host (e.g. step 2 resend) removes previous widget and renders in new host.
  currentHost = hostB;
  expect(await widget.token(TURNSTILE_ACTIONS.emailCode)).toEqual({ ok: true, token: `${TEST_TOKEN}.4` });
  expect(removed).toEqual(['widget-1', 'widget-2']);
  expect(renders[2]!.host).toBe(hostB);

  // Error callback returns 'failed'.
  mode = 'error';
  expect(await widget.token(TURNSTILE_ACTIONS.emailCode)).toEqual({ ok: false, reason: 'failed' });

  widget.dispose();
  expect(removed).toEqual(['widget-1', 'widget-2', 'widget-3']);
});

test('Turnstile copy is present in FR, EN and ES without em dashes', () => {
  for (const locale of ['fr', 'en', 'es'] as const) {
    for (const key of ['turnstileLoad', 'turnstileFailed'] as const) {
      const value = copy[locale][key];
      expect(value.length).toBeGreaterThan(10);
      expect(value).not.toContain('\u2014');
    }
  }
});
