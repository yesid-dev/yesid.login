// Cloudflare Turnstile verifier, handler gating, floor, budget isolation, and CSP checks.
import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Env } from '../src/env.ts';
import { createHandler } from '../src/index.ts';
import { LOGIN_HEADERS, loginHeaders } from '../src/pages/index.ts';
import { hashPassword } from '../src/auth/internal/password.ts';
import {
  TURNSTILE_ACTIONS,
  TURNSTILE_HEADER,
  TURNSTILE_SITEVERIFY_URL,
  turnstileEnabled,
  turnstileSiteKey,
  verifyTurnstile
} from '../src/auth/internal/turnstile.ts';
import { createExecutionContext, createTestDb } from './d1.ts';

// Cloudflare's documented dummy testing keys (used inside tests only).
const TEST_SITE_KEY = '1x00000000000000000000BB';
const TEST_SECRET_KEY = '1x0000000000000000000000000000000AA';
const TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
const ORIGIN = 'https://login.test';
const MEMBER_EMAIL = 'member@example.test';
const MEMBER_PASSWORD = 'correct horse battery staple';
const MEMBER_PHONE = '+15145550123';

let db: Database;
let d1: D1Database;
let mail: { to: string; text: string }[];
let smsSent: { to: string; text: string }[];
let verifyCalls: { secret: string | null; response: string | null; remoteip: string | null }[];
let siteverifyReply: (call: { secret: string | null; response: string | null; remoteip: string | null }) => Response | Promise<Response>;
const { ctx, flush } = createExecutionContext();
const originalFetch = globalThis.fetch;
const fastHandler = createHandler(undefined, { codeFloorMs: 0 });

const makeEnv = (overrides: Partial<Env> = {}) => ({
  DB: d1,
  BETTER_AUTH_SECRET: 'fixture-only-secret-with-at-least-32-characters',
  RESEND_API_KEY: 'fixture-only',
  EMAIL_FROM: 'login@example.test',
  ALERT_EMAIL: 'alerts@example.test',
  ASSETS: { fetch: () => new Response('asset') },
  SMS_SIGN_IN: 'on',
  TELNYX_API_KEY: 'fixture-telnyx-key',
  TELNYX_FROM: '+15145550199',
  SMS_DAILY_CAP: '50',
  ...overrides
}) as unknown as Env;

const turnstileEnv = (overrides: Partial<Env> = {}) => makeEnv({
  TURNSTILE_SITE_KEY: TEST_SITE_KEY,
  TURNSTILE_SECRET_KEY: TEST_SECRET_KEY,
  ...overrides
});

async function call(
  path: string,
  init: {
    handler?: ReturnType<typeof createHandler>;
    env?: Env;
    json?: unknown;
    method?: string;
    headers?: Record<string, string>;
    token?: string;
    ip?: string;
  } = {}
) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('Authorization', 'Bearer ' + init.token);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  if (init.ip) headers.set('cf-connecting-ip', init.ip);
  const response = await (init.handler ?? fastHandler)(
    new Request(ORIGIN + path, {
      method: init.method ?? (init.json === undefined ? 'GET' : 'POST'),
      headers,
      body: init.json === undefined ? undefined : JSON.stringify(init.json)
    }),
    init.env ?? turnstileEnv(),
    ctx
  );
  await flush();
  return response;
}

const lastMailCode = () => mail.at(-1)?.text.match(/\b\d{6}\b/)?.[0] ?? '';
const lastSmsCode = () => smsSent.at(-1)?.text.match(/#(\d{6})$/)?.[1] ?? '';

beforeEach(async () => {
  mail = [];
  smsSent = [];
  verifyCalls = [];
  siteverifyReply = () => Response.json({ success: true, hostname: 'login.test', action: TURNSTILE_ACTIONS.emailCode });
  ({ db, d1 } = createTestDb());
  const hashed = await hashPassword(MEMBER_PASSWORD);
  db.exec(`INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt,phone_number) VALUES
    ('member','M','${MEMBER_EMAIL}',1,NULL,0,0,'${MEMBER_PHONE}');
    INSERT INTO account (id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES
    ('acc-1','member','credential','member','${hashed}',0,0);
    INSERT INTO site (slug,owner,repo,branch,label,installation_id) VALUES ('a','owner','a','main','Site A','fake-a');
    INSERT INTO membership (site_slug,user_id,role) VALUES ('a','member','owner')`);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === TURNSTILE_SITEVERIFY_URL) {
      const form = init?.body as FormData;
      const seen = {
        secret: form.get('secret') as string | null,
        response: form.get('response') as string | null,
        remoteip: form.get('remoteip') as string | null
      };
      verifyCalls.push(seen);
      return siteverifyReply(seen);
    }
    if (url === 'https://api.resend.com/emails') {
      const body = JSON.parse(String(init?.body));
      mail.push({ to: body.to, text: body.text });
      return Response.json({ id: 'sent' });
    }
    if (url === 'https://api.telnyx.com/v2/messages') {
      const body = JSON.parse(String(init?.body));
      smsSent.push({ to: body.to, text: body.text });
      return Response.json({ data: { id: 'msg' } });
    }
    throw Error('unexpected request: ' + url);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  db.close();
});

test('turnstileEnabled requires both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY to be non-empty', () => {
  expect(turnstileEnabled({})).toBe(false);
  expect(turnstileEnabled({ TURNSTILE_SITE_KEY: TEST_SITE_KEY })).toBe(false);
  expect(turnstileEnabled({ TURNSTILE_SECRET_KEY: TEST_SECRET_KEY })).toBe(false);
  expect(turnstileEnabled({ TURNSTILE_SITE_KEY: '   ', TURNSTILE_SECRET_KEY: TEST_SECRET_KEY })).toBe(false);
  expect(turnstileEnabled({ TURNSTILE_SITE_KEY: TEST_SITE_KEY, TURNSTILE_SECRET_KEY: '  ' })).toBe(false);
  expect(turnstileSiteKey({ TURNSTILE_SITE_KEY: ` ${TEST_SITE_KEY} `, TURNSTILE_SECRET_KEY: TEST_SECRET_KEY })).toBe(TEST_SITE_KEY);
  expect(turnstileEnabled({ TURNSTILE_SITE_KEY: TEST_SITE_KEY, TURNSTILE_SECRET_KEY: TEST_SECRET_KEY })).toBe(true);
});

test('verifyTurnstile validates secret, token, remoteip, hostname and action, failing closed on every error', async () => {
  const seen: { url: string; method?: string; form: FormData }[] = [];
  const okFetch = async (url: string, init?: RequestInit) => {
    seen.push({ url, method: init?.method, form: init?.body as FormData });
    return Response.json({ success: true, hostname: 'LOGIN.YESID.DEV', action: TURNSTILE_ACTIONS.emailCode });
  };

  // Success with remoteIp and case-insensitive hostname.
  expect(await verifyTurnstile({
    secret: TEST_SECRET_KEY,
    token: TEST_TOKEN,
    remoteIp: '198.51.100.10',
    expectedHostname: 'login.yesid.dev',
    expectedAction: TURNSTILE_ACTIONS.emailCode,
    fetch: okFetch
  })).toBe(true);
  expect(seen).toHaveLength(1);
  expect(seen[0]!.url).toBe(TURNSTILE_SITEVERIFY_URL);
  expect(seen[0]!.method).toBe('POST');
  expect(seen[0]!.form.get('secret')).toBe(TEST_SECRET_KEY);
  expect(seen[0]!.form.get('response')).toBe(TEST_TOKEN);
  expect(seen[0]!.form.get('remoteip')).toBe('198.51.100.10');

  // Omits remoteip when blank.
  expect(await verifyTurnstile({
    secret: TEST_SECRET_KEY,
    token: TEST_TOKEN,
    remoteIp: '  ',
    expectedHostname: 'login.yesid.dev',
    expectedAction: TURNSTILE_ACTIONS.emailCode,
    fetch: okFetch
  })).toBe(true);
  expect(seen[1]!.form.get('remoteip')).toBeNull();

  // Missing, blank, or oversized token fails closed without calling fetch.
  let fetchCalled = false;
  const neverFetch = async () => { fetchCalled = true; return Response.json({ success: true }); };
  for (const badToken of [undefined, null, '', '   ', 'a'.repeat(2049)]) {
    expect(await verifyTurnstile({
      secret: TEST_SECRET_KEY,
      token: badToken,
      expectedHostname: 'login.yesid.dev',
      expectedAction: TURNSTILE_ACTIONS.emailCode,
      fetch: neverFetch
    })).toBe(false);
  }
  expect(fetchCalled).toBe(false);

  // Failure from Siteverify.
  expect(await verifyTurnstile({
    secret: TEST_SECRET_KEY,
    token: TEST_TOKEN,
    expectedHostname: 'login.yesid.dev',
    expectedAction: TURNSTILE_ACTIONS.emailCode,
    fetch: async () => Response.json({ success: false, 'error-codes': ['invalid-input-response'] })
  })).toBe(false);

  // Non-2xx or invalid JSON reply.
  expect(await verifyTurnstile({
    secret: TEST_SECRET_KEY,
    token: TEST_TOKEN,
    expectedHostname: 'login.yesid.dev',
    expectedAction: TURNSTILE_ACTIONS.emailCode,
    fetch: async () => new Response('down', { status: 503 })
  })).toBe(false);
  expect(await verifyTurnstile({
    secret: TEST_SECRET_KEY,
    token: TEST_TOKEN,
    expectedHostname: 'login.yesid.dev',
    expectedAction: TURNSTILE_ACTIONS.emailCode,
    fetch: async () => new Response('not-json', { status: 200 })
  })).toBe(false);

  // Wrong or missing hostname.
  for (const hostname of ['evil.test', '', undefined]) {
    expect(await verifyTurnstile({
      secret: TEST_SECRET_KEY,
      token: TEST_TOKEN,
      expectedHostname: 'login.yesid.dev',
      expectedAction: TURNSTILE_ACTIONS.emailCode,
      fetch: async () => Response.json({ success: true, hostname, action: TURNSTILE_ACTIONS.emailCode })
    })).toBe(false);
  }

  // Wrong or missing action.
  for (const action of [TURNSTILE_ACTIONS.password, '', undefined]) {
    expect(await verifyTurnstile({
      secret: TEST_SECRET_KEY,
      token: TEST_TOKEN,
      expectedHostname: 'login.yesid.dev',
      expectedAction: TURNSTILE_ACTIONS.emailCode,
      fetch: async () => Response.json({ success: true, hostname: 'login.yesid.dev', action })
    })).toBe(false);
  }

  // Timeout via AbortSignal.timeout.
  expect(await verifyTurnstile({
    secret: TEST_SECRET_KEY,
    token: TEST_TOKEN,
    expectedHostname: 'login.yesid.dev',
    expectedAction: TURNSTILE_ACTIONS.emailCode,
    timeoutMs: 25,
    fetch: (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')));
    })
  })).toBe(false);

  // Network error fails closed and logs no token or secret.
  const originalError = console.error;
  const logged: unknown[][] = [];
  console.error = (...args) => { logged.push(args); };
  try {
    expect(await verifyTurnstile({
      secret: TEST_SECRET_KEY,
      token: TEST_TOKEN,
      expectedHostname: 'login.yesid.dev',
      expectedAction: TURNSTILE_ACTIONS.emailCode,
      fetch: async () => { throw new Error('network down'); }
    })).toBe(false);
    expect(JSON.stringify(logged)).not.toContain(TEST_SECRET_KEY);
    expect(JSON.stringify(logged)).not.toContain(TEST_TOKEN);
  } finally {
    console.error = originalError;
  }
});

test('with Turnstile on, missing or failed token refuses all three routes without spending budgets and respects the floor', async () => {
  const routes = [
    { path: '/auth/api/email-otp/send-verification-otp', json: { email: MEMBER_EMAIL, type: 'sign-in' }, action: TURNSTILE_ACTIONS.emailCode },
    { path: '/auth/api/sign-in/email', json: { email: MEMBER_EMAIL, password: MEMBER_PASSWORD }, action: TURNSTILE_ACTIONS.password },
    { path: '/auth/sms/send', json: { phone: MEMBER_PHONE }, action: TURNSTILE_ACTIONS.smsCode }
  ] as const;

  // Missing token -> 403, no siteverify call, no budget touched, no send.
  for (const route of routes) {
    const res = await call(route.path, { json: route.json, ip: '198.51.100.1' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ message: 'Verification failed' });
  }
  expect(verifyCalls).toHaveLength(0);
  expect(db.query('SELECT count(*) AS n FROM code_budget').get()).toEqual({ n: 0 });
  expect(db.query('SELECT count(*) AS n FROM sms_budget').get()).toEqual({ n: 0 });
  expect(mail).toHaveLength(0);
  expect(smsSent).toHaveLength(0);

  // Failed siteverify -> 403, no budget touched, no send.
  siteverifyReply = () => Response.json({ success: false, 'error-codes': ['invalid-input-response'] });
  for (const route of routes) {
    const res = await call(route.path, { json: route.json, ip: '198.51.100.2', headers: { [TURNSTILE_HEADER]: TEST_TOKEN } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ message: 'Verification failed' });
  }
  expect(verifyCalls).toHaveLength(3);
  expect(db.query('SELECT count(*) AS n FROM code_budget').get()).toEqual({ n: 0 });
  expect(db.query('SELECT count(*) AS n FROM sms_budget').get()).toEqual({ n: 0 });
  expect(mail).toHaveLength(0);
  expect(smsSent).toHaveLength(0);

  // Wrong action (replaying an email-code token on password or SMS) -> 403, no budget touched.
  siteverifyReply = () => Response.json({ success: true, hostname: 'login.test', action: TURNSTILE_ACTIONS.emailCode });
  for (const route of routes.slice(1)) {
    const res = await call(route.path, { json: route.json, ip: '198.51.100.3', headers: { [TURNSTILE_HEADER]: TEST_TOKEN } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ message: 'Verification failed' });
  }
  expect(db.query('SELECT count(*) AS n FROM code_budget').get()).toEqual({ n: 0 });
  expect(db.query('SELECT count(*) AS n FROM sms_budget').get()).toEqual({ n: 0 });

  // Refusals are still held to the floor.
  const floorMs = 120;
  const timedHandler = createHandler(undefined, { codeFloorMs: floorMs });
  for (const route of routes) {
    const started = performance.now();
    const res = await call(route.path, { handler: timedHandler, json: route.json, ip: '198.51.100.4' });
    expect(res.status).toBe(403);
    expect(performance.now() - started).toBeGreaterThanOrEqual(floorMs - 10);
  }
});

test('with Turnstile on, passing tokens succeed and ungated routes stay open without a token', async () => {
  // 1. Email code send passes with matching action and ip.
  siteverifyReply = () => Response.json({ success: true, hostname: 'login.test', action: TURNSTILE_ACTIONS.emailCode });
  const emailSend = await call('/auth/api/email-otp/send-verification-otp', {
    json: { email: MEMBER_EMAIL, type: 'sign-in' },
    ip: '198.51.100.20',
    headers: { [TURNSTILE_HEADER]: TEST_TOKEN }
  });
  expect(emailSend.status).toBe(200);
  expect(mail).toHaveLength(1);
  expect(verifyCalls.at(-1)).toEqual({ secret: TEST_SECRET_KEY, response: TEST_TOKEN, remoteip: '198.51.100.20' });

  // Email code check is NOT gated by Turnstile.
  const verifyBefore = verifyCalls.length;
  const emailSignIn = await call('/auth/api/sign-in/email-otp', {
    json: { email: MEMBER_EMAIL, otp: lastMailCode() },
    ip: '198.51.100.20'
  });
  expect(emailSignIn.status).toBe(200);
  const bearer = emailSignIn.headers.get('set-auth-token')!;
  expect(bearer).toBeTruthy();
  expect((await call('/auth/bind', { token: bearer, json: { slug: 'a' } })).status).toBe(200);

  // Account email-verification code request is NOT gated by Turnstile.
  const accountCode = await call('/auth/api/email-otp/send-verification-otp', {
    token: bearer,
    json: { type: 'email-verification' },
    headers: { 'X-Login-Purpose': 'security' }
  });
  expect(accountCode.status).toBe(200);

  // Passkey options and second-factor are NOT gated by Turnstile.
  const passkeyOpts = await call('/auth/api/passkey/generate-authenticate-options', { method: 'GET' });
  expect(passkeyOpts.status).toBe(200);
  const secondStep = await call('/auth/second-factor', { json: { code: '123456' } });
  expect(secondStep.status).toBe(401);
  expect(verifyCalls.length).toBe(verifyBefore);

  // 2. Password sign-in passes with matching action.
  siteverifyReply = () => Response.json({ success: true, hostname: 'login.test', action: TURNSTILE_ACTIONS.password });
  const passwordSignIn = await call('/auth/api/sign-in/email', {
    json: { email: MEMBER_EMAIL, password: MEMBER_PASSWORD },
    ip: '198.51.100.21',
    headers: { [TURNSTILE_HEADER]: TEST_TOKEN }
  });
  expect(passwordSignIn.status).toBe(200);
  expect(passwordSignIn.headers.get('set-auth-token')).toBeTruthy();

  // 3. SMS code send passes with matching action, and SMS code check stays ungated.
  siteverifyReply = () => Response.json({ success: true, hostname: 'login.test', action: TURNSTILE_ACTIONS.smsCode });
  const smsSend = await call('/auth/sms/send', {
    json: { phone: MEMBER_PHONE },
    ip: '198.51.100.22',
    headers: { [TURNSTILE_HEADER]: TEST_TOKEN }
  });
  expect(smsSend.status).toBe(200);
  expect(smsSent).toHaveLength(1);

  const callsBeforeSmsVerify = verifyCalls.length;
  const smsVerify = await call('/auth/sms/sign-in', {
    json: { phone: MEMBER_PHONE, code: lastSmsCode() },
    ip: '198.51.100.22'
  });
  expect(smsVerify.status).toBe(200);
  expect(smsVerify.headers.get('set-auth-token')).toBeTruthy();
  expect(verifyCalls.length).toBe(callsBeforeSmsVerify);
});

test('with Turnstile off (or half configured), all three routes behave exactly as before without calling siteverify', async () => {
  for (const env of [
    makeEnv(),
    makeEnv({ TURNSTILE_SITE_KEY: TEST_SITE_KEY }),
    makeEnv({ TURNSTILE_SECRET_KEY: TEST_SECRET_KEY })
  ]) {
    db.exec('DELETE FROM rateLimit; DELETE FROM code_budget; DELETE FROM sms_budget');
    expect((await call('/auth/api/email-otp/send-verification-otp', { env, json: { email: MEMBER_EMAIL, type: 'sign-in' }, ip: '198.51.100.30' })).status).toBe(200);
    expect((await call('/auth/api/sign-in/email', { env, json: { email: MEMBER_EMAIL, password: MEMBER_PASSWORD }, ip: '198.51.100.30' })).status).toBe(200);
    expect((await call('/auth/sms/send', { env, json: { phone: MEMBER_PHONE }, ip: '198.51.100.30' })).status).toBe(200);
  }
  expect(verifyCalls).toHaveLength(0);
});

test('sign-in HTML and CSP carry Turnstile only when enabled, and never on Account, People, Legal, Editor or 404', async () => {
  // Off: CSP is byte-for-byte identical to LOGIN_HEADERS and HTML omits data-turnstile.
  expect(loginHeaders(false)).toBe(LOGIN_HEADERS);
  for (const env of [makeEnv(), makeEnv({ TURNSTILE_SITE_KEY: TEST_SITE_KEY }), makeEnv({ TURNSTILE_SECRET_KEY: TEST_SECRET_KEY })]) {
    for (const path of ['/', '/auth/popup']) {
      const res = await call(path, { env });
      expect(res.headers.get('Content-Security-Policy')).toBe(LOGIN_HEADERS['Content-Security-Policy']);
      expect(res.headers.get('Content-Security-Policy')).not.toContain('challenges.cloudflare.com');
      expect(res.headers.get('Content-Security-Policy')).not.toContain('frame-src');
      expect(await res.text()).not.toContain('data-turnstile');
    }
  }

  // On: sign-in routes expose data-turnstile and allow challenges.cloudflare.com in script-src and frame-src.
  const on = turnstileEnv();
  for (const path of ['/', '/auth/popup']) {
    const res = await call(path, { env: on });
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com;");
    expect(csp).toContain("frame-src https://challenges.cloudflare.com;");
    expect(csp).toContain("connect-src 'self';");
    expect(await res.text()).toContain(`data-turnstile="${TEST_SITE_KEY}"`);
  }

  // Non-sign-in pages never receive data-turnstile or Turnstile CSP even when Turnstile is on.
  for (const path of ['/account', '/a/people', '/legal/privacy', '/legal/terms', '/a/', '/missing-page']) {
    const res = await call(path, { env: on, headers: { Accept: 'text/html' } });
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    expect(csp).not.toContain('challenges.cloudflare.com');
    expect(await res.text()).not.toContain('data-turnstile');
  }
});
