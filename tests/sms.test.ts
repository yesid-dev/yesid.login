// Optional +1 SMS codes, through the real handler, Better Auth and the migrations.
import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHandler } from '../src/index.ts';
import { securityNoticeEmail } from '../src/mail/index.ts';
import type { Env } from '../src/env.ts';
import { maskPhone, normalizePhone } from '../src/phone.ts';
import { smsMessage } from '../src/auth/internal/sms.ts';
import { currentStep, totpAt } from '../src/auth/internal/totp.ts';
import { createExecutionContext, createTestDb } from './d1.ts';

const ORIGIN = 'https://login.test';
const TELNYX_KEY = 'fixture-telnyx-secret-key';
const TELNYX_FROM = '+15145550199';
const MEMBER_PHONE = '+15145550123';
const OTHER_PHONE = '+14165550188';
const UNKNOWN_PHONE = '+16135550177';

let db: Database;
let d1: D1Database;
let mail: { to: string; subject: string; text: string }[];
let smsSent: { url: string; auth: string | null; from: string; to: string; text: string }[];
let telnyxStatus: number | 'throw';
const { ctx, flush } = createExecutionContext();
const originalFetch = globalThis.fetch;
const handler = createHandler(undefined, { codeFloorMs: 0 });

const makeEnv = (overrides: Partial<Env> = {}) => ({
  DB: d1,
  BETTER_AUTH_SECRET: 'fixture-only-secret-with-at-least-32-characters',
  RESEND_API_KEY: 'fixture-only',
  EMAIL_FROM: 'login@example.test',
  ALERT_EMAIL: 'alerts@example.test',
  ASSETS: { fetch: () => new Response('asset') },
  SMS_SIGN_IN: 'on',
  TELNYX_API_KEY: TELNYX_KEY,
  TELNYX_FROM,
  SMS_DAILY_CAP: '50',
  ...overrides
}) as unknown as Env;

async function call(path: string, init: { token?: string; json?: unknown; method?: string; headers?: Record<string, string>; env?: Partial<Env>; ip?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('Authorization', 'Bearer ' + init.token);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  if (init.ip) headers.set('cf-connecting-ip', init.ip);
  const response = await handler(
    new Request(ORIGIN + path, {
      method: init.method ?? (init.json === undefined ? 'GET' : 'POST'),
      headers,
      body: init.json === undefined ? undefined : JSON.stringify(init.json)
    }),
    makeEnv(init.env),
    ctx
  );
  await flush();
  return response;
}

const lastMailCode = () => mail.at(-1)?.text.match(/\b\d{6}\b/)?.[0] ?? '';
const lastSmsCode = () => smsSent.at(-1)?.text.match(/#(\d{6})$/)?.[1] ?? '';
const reply = async (response: Response) => `${response.status} ${await response.text()}`;

async function signedIn(email = 'member@example.test', slug = 'a') {
  db.exec('DELETE FROM rateLimit');
  await call('/auth/api/email-otp/send-verification-otp', { json: { email, type: 'sign-in' } });
  const signIn = await call('/auth/api/sign-in/email-otp', { json: { email, otp: lastMailCode() } });
  const token = signIn.headers.get('set-auth-token')!;
  expect((await call('/auth/bind', { token, json: { slug } })).status).toBe(200);
  return token;
}

async function confirmByEmail(token: string) {
  await call('/auth/api/email-otp/send-verification-otp', { token, json: { type: 'email-verification' }, headers: { 'X-Login-Purpose': 'security' } });
  return call('/auth/security/confirm', { token, json: { code: lastMailCode() } });
}

beforeEach(() => {
  mail = [];
  smsSent = [];
  telnyxStatus = 200;
  ({ db, d1 } = createTestDb());
  db.exec(`INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt,phone_number) VALUES
    ('member','M','member@example.test',1,NULL,0,0,'${MEMBER_PHONE}'),
    ('other','O','other@example.test',1,NULL,0,0,'${OTHER_PHONE}'),
    ('removed','R','removed@example.test',1,NULL,0,0,'+15145550144');
    INSERT INTO site (slug,owner,repo,branch,label,installation_id) VALUES ('a','owner','a','main','Site A','fake-a');
    INSERT INTO membership (site_slug,user_id,role) VALUES ('a','member','owner'),('a','other','it')`);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === 'https://api.resend.com/emails') {
      const body = JSON.parse(String(init?.body));
      mail.push({ to: body.to, subject: body.subject, text: body.text });
      return Response.json({ id: 'sent' });
    }
    if (url === 'https://api.telnyx.com/v2/messages') {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body));
      smsSent.push({ url, auth: headers.get('Authorization'), from: body.from, to: body.to, text: body.text });
      if (telnyxStatus === 'throw') throw Error('network down');
      return new Response(JSON.stringify({ data: { id: 'msg' } }), { status: telnyxStatus });
    }
    throw Error('unexpected request: ' + url);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  db.close();
});

test('phone normalization accepts +1 NANP formats and rejects everything else', () => {
  for (const [raw, expected] of [
    ['5145550123', '+15145550123'],
    ['15145550123', '+15145550123'],
    ['+15145550123', '+15145550123'],
    ['(514) 555-0123', '+15145550123'],
    ['+1 (514) 555.0123', '+15145550123'],
    [' 1-514-555-0123 ', '+15145550123'],
    ['212.234.5678', '+12122345678']
  ] as const) {
    expect(normalizePhone(raw)).toBe(expected);
  }
  for (const bad of [
    '', '   ', '123', '+447700900123', '+33612345678', '+573001234567',
    '+11145550123', '+15141550123', '+10145550123', '+15140550123',
    // Anti-pumping guard: toll-free, premium, non-geographic, N11 service codes, and non-CA/US NANP territories.
    '+18005550123', '+18886430321', '+19005550123', '+19765550123', '+15149760123',
    '+15005550123', '+16005550123', '+14115550123', '+15149110123',
    '+18095550123', '+18765550123', '+17875550123',
    '514-555-0123 ext 4', '514-555-012a', '+151455501234', '++15145550123',
    '1'.repeat(40), 5145550123, null, undefined
  ]) {
    expect(normalizePhone(bad)).toBeUndefined();
  }
  expect(maskPhone('+15145550123')).toBe('+1 ••• ••• ••23');
});

test('fail-closed flag: off or missing Telnyx settings return 404 everywhere, hide UI and send nothing', async () => {
  const token = await signedIn();
  await confirmByEmail(token);
  const offStates: Partial<Env>[] = [
    { SMS_SIGN_IN: undefined },
    { SMS_SIGN_IN: 'off' },
    { SMS_SIGN_IN: 'true' },
    { TELNYX_API_KEY: '' },
    { TELNYX_API_KEY: '   ' },
    { TELNYX_FROM: '' },
    { TELNYX_FROM: undefined }
  ];
  for (const overrides of offStates) {
    expect(await reply(await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, env: overrides }))).toBe('404 {"message":"Not found"}');
    expect(await reply(await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: '123456' }, env: overrides }))).toBe('404 {"message":"Not found"}');
    expect(await reply(await call('/auth/security/phone', { token, json: { phone: UNKNOWN_PHONE }, env: overrides }))).toBe('404 {"message":"Not found"}');
    expect(await reply(await call('/auth/security/phone/confirm', { token, json: { code: '123456' }, env: overrides }))).toBe('404 {"message":"Not found"}');
    expect(await reply(await call('/auth/security/phone', { json: { phone: UNKNOWN_PHONE }, env: overrides }))).toBe('404 {"message":"Not found"}');
    const summary = await (await call('/auth/security', { token, env: overrides })).json() as { sms: boolean; phone: string | null };
    expect(summary.sms).toBe(false);
    // A number saved before SMS was turned off stays visible, so its owner can still remove it.
    expect(summary.phone).toBe(maskPhone(MEMBER_PHONE));
    const home = await (await call('/', { env: overrides })).text();
    expect(home).not.toContain('data-sms');
    expect(await (await call('/account?site=example', { env: overrides })).text()).not.toContain('data-sms');
  }
  expect(smsSent).toHaveLength(0);
  expect((await call('/auth/security/phone', { token, method: 'DELETE', env: { SMS_SIGN_IN: 'off' } })).status).toBe(200);
  expect((await call('/auth/security/phone', { token, method: 'DELETE', env: { SMS_SIGN_IN: 'off' } })).status).toBe(404);

  // When fully on, the home shell carries data-sms="on" and keeps CSP unchanged.
  const onHome = await call('/');
  expect(await onHome.text()).toContain('data-sms="on"');
  expect(onHome.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
  // Account's shell carries the same flag, so its Phone card holds its place before the methods load.
  const onAccount = await call('/account?site=example');
  expect(onAccount.status).toBe(200);
  expect(await onAccount.text()).toContain('data-sms="on"');
});

test('send gives identical replies for known, unknown, removed, over-budget, capped and delivery-failed numbers', async () => {
  const replies: string[] = [];
  // Known eligible member.
  replies.push(await reply(await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.1' })));
  expect(smsSent).toHaveLength(1);
  // Unknown number sends nothing.
  replies.push(await reply(await call('/auth/sms/send', { json: { phone: UNKNOWN_PHONE }, ip: '198.51.100.2' })));
  expect(smsSent).toHaveLength(1);
  // User with no eligible membership sends nothing.
  replies.push(await reply(await call('/auth/sms/send', { json: { phone: '+15145550144' }, ip: '198.51.100.3' })));
  expect(smsSent).toHaveLength(1);
  // Per-phone hourly cap (3/hour): 2nd and 3rd send, 4th sends nothing with identical reply.
  replies.push(await reply(await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.4' })));
  replies.push(await reply(await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.5' })));
  expect(smsSent).toHaveLength(3);
  replies.push(await reply(await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.6' })));
  expect(smsSent).toHaveLength(3);
  // Global daily cap reached: sends nothing and raises throttled sms-cap Operator alert.
  replies.push(await reply(await call('/auth/sms/send', { json: { phone: OTHER_PHONE }, ip: '198.51.100.7', env: { SMS_DAILY_CAP: '3' } })));
  expect(smsSent).toHaveLength(3);
  expect(mail.some(m => m.to === 'alerts@example.test' && m.text.includes('sms-cap'))).toBe(true);
  // Telnyx failure: identical reply, raises sms-delivery alert, cleans up undelivered code.
  telnyxStatus = 502;
  replies.push(await reply(await call('/auth/sms/send', { json: { phone: OTHER_PHONE }, ip: '198.51.100.8', env: { SMS_DAILY_CAP: '50' } })));
  expect(smsSent).toHaveLength(4);
  expect(mail.some(m => m.to === 'alerts@example.test' && m.text.includes('sms-delivery; HTTP 502'))).toBe(true);
  expect(await reply(await call('/auth/sms/sign-in', { json: { phone: OTHER_PHONE, code: lastSmsCode() }, ip: '198.51.100.8' })))
    .toBe('400 {"message":"Invalid or expired code"}');

  expect(new Set(replies)).toEqual(new Set(['200 {"success":true}']));
  // Invalid format is 400 Invalid phone number, independent of accounts.
  expect(await reply(await call('/auth/sms/send', { json: { phone: '+447700900123' }, ip: '198.51.100.9' })))
    .toBe('400 {"message":"Invalid phone number"}');
});

test('per-IP send budget answers 429 after 5 sends an hour', async () => {
  for (let i = 0; i < 5; i++) {
    const res = await call('/auth/sms/send', { json: { phone: `+151455501${String(10 + i)}` }, ip: '203.0.113.10' });
    expect(res.status).toBe(200);
  }
  const blocked = await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '203.0.113.10' });
  expect(blocked.status).toBe(429);
  expect(smsSent).toHaveLength(0);
});

test('Telnyx payload matches v2 messages API with pure ASCII single-segment GSM-7 templates for sign-in and enrollment across all locales', async () => {
  for (const [lang, expected, warning, optOut] of [
    ['fr', 'yesid.dev : votre code de connexion est ', 'Ne le partagez pas', 'STOP=arret'],
    ['en', 'yesid.dev: your sign-in code is ', 'Never share it', 'STOP=opt out'],
    ['es', 'yesid.dev: tu codigo de acceso es ', 'No lo compartas', 'STOP=baja']
  ] as const) {
    await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, headers: { 'X-Login-Language': lang }, ip: `198.51.100.${lang.charCodeAt(0)}` });
    const msg = smsSent.at(-1)!;
    expect(msg.url).toBe('https://api.telnyx.com/v2/messages');
    expect(msg.auth).toBe(`Bearer ${TELNYX_KEY}`);
    expect(msg.from).toBe(TELNYX_FROM);
    expect(msg.to).toBe(MEMBER_PHONE);
    expect(msg.text).toContain(expected);
    expect(msg.text).toContain(warning);
    expect(msg.text).toContain(optOut);
    expect(msg.text).toMatch(/5 minut/);
    expect(msg.text).toMatch(/\n\n@login\.test #\d{6}$/);
    // Every locale (including Spanish) stays pure ASCII GSM-7 within one segment even on staging.
    for (const host of ['login.yesid.dev', 'staging.login.yesid.dev'] as const) {
      for (const purpose of ['sign-in', 'enroll'] as const) {
        const rendered = smsMessage('123456', lang, host, purpose);
        expect(rendered.length, `${purpose} ${lang} ${host}`).toBeLessThanOrEqual(155);
        expect(rendered, `${purpose} ${lang} ${host}`).toMatch(/^[\x0A\x20-\x7E]+$/);
        expect(rendered, `${purpose} ${lang} ${host}`).toContain(`\n\n@${host} #123456`);
      }
    }
  }
  // Neither sms_code nor code_budget holds raw phone numbers or IPs.
  const codeRows = JSON.stringify(db.query('SELECT * FROM sms_code').all());
  const budgetRows = JSON.stringify(db.query('SELECT * FROM code_budget').all());
  expect(codeRows).not.toContain('5145550123');
  expect(budgetRows).not.toContain('5145550123');
  expect(budgetRows).not.toContain('198.51.100');
});

test('TFV readiness: wrangler.toml pre-wires production TELNYX_FROM while keeping SMS fail-closed off, and /login/sms-opt-in-en.png is publicly reachable', async () => {
  const { smsEnabled } = await import('../src/auth/index.ts');
  const toml = await Bun.file('wrangler.toml').text();
  expect(toml).not.toMatch(/^\s*(?:SMS_SIGN_IN|TELNYX_API_KEY)\s*=/m);
  const [prodSection = '', stagingSection = ''] = toml.split(/^\[env\.staging\]\s*$/m);
  expect(prodSection).toMatch(/^\s*TELNYX_FROM\s*=\s*"\+18886430321"\s*$/m);
  expect(stagingSection).not.toMatch(/^\s*TELNYX_FROM\s*=/m);
  expect(smsEnabled({ SMS_SIGN_IN: undefined, TELNYX_API_KEY: undefined, TELNYX_FROM: '+18886430321' })).toBe(false);
  expect(smsEnabled({ SMS_SIGN_IN: undefined, TELNYX_API_KEY: undefined, TELNYX_FROM: undefined })).toBe(false);

  const pngBytes = new Uint8Array(await Bun.file('public/login/sms-opt-in-en.png').arrayBuffer());
  expect([...pngBytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

  const response = await handler(
    new Request('https://login.yesid.dev/login/sms-opt-in-en.png'),
    makeEnv({
      SMS_SIGN_IN: undefined,
      TELNYX_API_KEY: undefined,
      TELNYX_FROM: '+18886430321',
      ASSETS: { fetch: (req: Request) => new Response(Bun.file('public' + new URL(req.url).pathname), { headers: { 'Content-Type': 'image/png' } }) } as unknown as Fetcher
    }),
    ctx
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('image/png');
  expect(response.headers.get('X-Robots-Tag')).toBeNull();

  const headers = await Bun.file('public/_headers').text();
  expect(headers).toContain('/login/sms-opt-in-en.png');
  expect(headers).toContain("img-src 'self'");
});

test('SMS sign-in enforces 3 wrong tries, expiry, replacement, single use, replay, per-phone check cap and bearer-only tokens', async () => {
  // Replacement: only the newest code works.
  await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.1' });
  const firstCode = lastSmsCode();
  await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.2' });
  const secondCode = lastSmsCode();
  expect(await reply(await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: firstCode === secondCode ? '000000' : firstCode }, ip: '198.51.100.2' })))
    .toBe('400 {"message":"Invalid or expired code"}');

  // 2 wrong tries total still allows the right code; sign-in returns signed bearer and no Set-Cookie.
  expect((await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: secondCode === '000000' ? '111111' : '000000' }, ip: '198.51.100.2' })).status).toBe(400);
  const ok = await call('/auth/sms/sign-in', { json: { phone: '(514) 555-0123', code: secondCode }, ip: '198.51.100.2' });
  expect(ok.status).toBe(200);
  expect(ok.headers.get('Set-Cookie')).toBeNull();
  const token = ok.headers.get('set-auth-token');
  expect(token).toBeTruthy();
  expect(await (await call('/auth/sites', { token: token! })).json()).toEqual([{ slug: 'a', label: 'Site A', role: 'owner' }]);

  // Single use: replaying the consumed code fails.
  expect(await reply(await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: secondCode }, ip: '198.51.100.2' })))
    .toBe('400 {"message":"Invalid or expired code"}');

  // 3 wrong tries lock out even the right code.
  db.exec('DELETE FROM code_budget');
  await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.3' });
  const lockedCode = lastSmsCode();
  const wrong = lockedCode === '999999' ? '888888' : '999999';
  for (let i = 0; i < 3; i++) {
    expect((await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: wrong }, ip: '198.51.100.3' })).status).toBe(400);
  }
  expect((await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: lockedCode }, ip: '198.51.100.3' })).status).toBe(400);

  // Expiry: expired code is refused.
  await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.4' });
  const expiringCode = lastSmsCode();
  db.exec('UPDATE sms_code SET expires_at = unixepoch() - 1');
  expect((await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: expiringCode }, ip: '198.51.100.4' })).status).toBe(400);

  // Per-phone check cap (10/hour) stops rotating IPs from grinding codes.
  db.exec('DELETE FROM code_budget');
  await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.5' });
  const grindCode = lastSmsCode();
  for (let i = 0; i < 10; i++) {
    await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: '000000' }, ip: `198.51.100.${20 + i}` });
  }
  // Even after refreshing the code row, the 11th check in the hour is refused.
  db.exec('UPDATE sms_code SET attempts = 0');
  expect((await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: grindCode }, ip: '198.51.100.99' })).status).toBe(400);

  // Closed router still refuses internal Better Auth paths.
  expect((await call('/auth/api/sign-in-sms', { json: { phone: MEMBER_PHONE, code: grindCode } })).status).toBe(403);
});

test('a removed member gets no session even with a valid SMS code, and two-step verification still applies', async () => {
  // Two-step verification applies to SMS sign-in.
  const token = await signedIn();
  await confirmByEmail(token);
  const started = await (await call('/auth/security/two-step', { token, json: {} })).json() as { secret: string };
  expect((await call('/auth/security/two-step/confirm', { token, json: { code: await totpAt(started.secret, currentStep()) } })).status).toBe(200);

  await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.1' });
  const smsSignIn = await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code: lastSmsCode() }, ip: '198.51.100.1' });
  expect(smsSignIn.status).toBe(200);
  expect(smsSignIn.headers.get('X-Login-Second-Factor')).toBe('required');
  const pendingToken = smsSignIn.headers.get('set-auth-token')!;
  expect((await call('/auth/sites', { token: pendingToken })).status).toBe(401);
  expect((await call('/auth/second-factor', { token: pendingToken, json: { code: await totpAt(started.secret, currentStep() + 1) } })).status).toBe(200);
  expect((await call('/auth/sites', { token: pendingToken })).status).toBe(200);

  // Removed member cannot mint a session even with an already-issued valid code.
  await call('/auth/sms/send', { json: { phone: OTHER_PHONE }, ip: '198.51.100.2' });
  const validCode = lastSmsCode();
  db.exec("DELETE FROM membership WHERE user_id = 'other'");
  const beforeSessions = (db.query("SELECT count(*) AS n FROM session WHERE userId = 'other'").get() as { n: number }).n;
  const refused = await call('/auth/sms/sign-in', { json: { phone: OTHER_PHONE, code: validCode }, ip: '198.51.100.2' });
  expect(await reply(refused)).toBe('400 {"message":"Invalid or expired code"}');
  expect(refused.headers.get('set-auth-token')).toBeNull();
  const afterSessions = (db.query("SELECT count(*) AS n FROM session WHERE userId = 'other'").get() as { n: number }).n;
  expect(afterSessions).toBe(beforeSessions);
});

test('Account phone enrollment needs Confirmation, hides conflicts, sends security notice, masks and removes cleanly', async () => {
  db.exec("UPDATE user SET phone_number = NULL WHERE id = 'member'");
  const token = await signedIn();
  const initial = await (await call('/auth/security', { token })).json() as { sms: boolean; phone: string | null };
  expect(initial).toMatchObject({ sms: true, phone: null });

  // Without Confirmation, all phone mutations return 403.
  expect((await call('/auth/security/phone', { token, json: { phone: UNKNOWN_PHONE } })).status).toBe(403);
  expect((await call('/auth/security/phone/confirm', { token, json: { code: '123456' } })).status).toBe(403);
  expect((await call('/auth/security/phone', { token, method: 'DELETE' })).status).toBe(403);

  await confirmByEmail(token);

  // Number already owned by another person gets the same 200 success and sends nothing.
  expect(await reply(await call('/auth/security/phone', { token, json: { phone: OTHER_PHONE }, ip: '198.51.100.1' }))).toBe('200 {"success":true}');
  expect(smsSent).toHaveLength(0);

  // Enrolling a free number sends distinct link-phone copy, never stores plaintext phone in sms_code, confirms and sends notice.
  expect(await reply(await call('/auth/security/phone', { token, json: { phone: '(613) 555-0177' }, headers: { 'X-Login-Language': 'en' }, ip: '198.51.100.2' }))).toBe('200 {"success":true}');
  expect(smsSent).toHaveLength(1);
  expect(smsSent[0]!.to).toBe(UNKNOWN_PHONE);
  expect(smsSent[0]!.text).toContain('link this number');
  expect(smsSent[0]!.text).not.toContain('sign-in code');
  expect(JSON.stringify(db.query('SELECT * FROM sms_code').all())).not.toContain('6135550177');

  const enrollCode = lastSmsCode();
  expect(await reply(await call('/auth/security/phone/confirm', { token, json: { code: enrollCode === '000000' ? '111111' : '000000' } })))
    .toBe('400 {"message":"Invalid or expired code"}');
  const confirmed = await call('/auth/security/phone/confirm', { token, json: { code: enrollCode }, headers: { 'X-Login-Language': 'en' } });
  expect(confirmed.status).toBe(200);
  expect(await confirmed.json()).toEqual({ success: true, phone: '+1 ••• ••• ••77' });
  expect(mail.at(-1)?.subject).toBe('Phone number added');

  const afterAdd = await (await call('/auth/security', { token })).json() as { sms: boolean; phone: string | null };
  expect(afterAdd).toMatchObject({ sms: true, phone: '+1 ••• ••• ••77' });

  // Concurrent unique conflict on confirm reads as neutral 400.
  expect((await call('/auth/security/phone', { token, json: { phone: '+14385550155' }, ip: '198.51.100.3' })).status).toBe(200);
  const raceCode = lastSmsCode();
  db.exec("UPDATE user SET phone_number = '+14385550155' WHERE id = 'other'");
  expect(await reply(await call('/auth/security/phone/confirm', { token, json: { code: raceCode } })))
    .toBe('400 {"message":"Invalid or expired code"}');

  // Removing clears phone_number and any pending SMS codes.
  expect((await call('/auth/security/phone', { token, method: 'DELETE' })).status).toBe(200);
  expect((await (await call('/auth/security', { token })).json() as { phone: string | null }).phone).toBeNull();
  expect((await call('/auth/security/phone', { token, method: 'DELETE' })).status).toBe(404);
});

test('console.error never contains phone numbers, codes, email addresses, API keys or tokens', async () => {
  const entries: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { entries.push(args); };
  try {
    telnyxStatus = 500;
    await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.1' });
    telnyxStatus = 'throw';
    await call('/auth/sms/send', { json: { phone: OTHER_PHONE }, ip: '198.51.100.2' });
    telnyxStatus = 200;
    await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.3' });
    const code = lastSmsCode();
    db.exec("DELETE FROM membership WHERE user_id = 'member'");
    await call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code }, ip: '198.51.100.3' });

    const logged = JSON.stringify(entries);
    for (const secret of [MEMBER_PHONE, OTHER_PHONE, '5145550123', '4165550188', 'member@example.test', 'other@example.test', TELNYX_KEY, code]) {
      expect(logged).not.toContain(secret);
    }
    expect(entries.length).toBeGreaterThan(0);
  } finally {
    console.error = originalError;
  }
});

test('SMS sign-in endpoints honour codeFloorMs', async () => {
  const timedHandler = createHandler(undefined, { codeFloorMs: 40 });
  const run = async (path: string, body: object) => {
    const start = Date.now();
    const res = await timedHandler(
      new Request(ORIGIN + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      makeEnv(),
      ctx
    );
    await flush();
    return { status: res.status, elapsed: Date.now() - start };
  };
  const send = await run('/auth/sms/send', { phone: UNKNOWN_PHONE });
  expect(send.status).toBe(200);
  expect(send.elapsed).toBeGreaterThanOrEqual(30);
  const check = await run('/auth/sms/sign-in', { phone: UNKNOWN_PHONE, code: '123456' });
  expect(check.status).toBe(400);
  expect(check.elapsed).toBeGreaterThanOrEqual(30);
});

test('concurrent sign-in attempts with the same SMS code yield at most one session, and phone-added notices stay aligned across locales', async () => {
  await call('/auth/sms/send', { json: { phone: MEMBER_PHONE }, ip: '198.51.100.1' });
  const code = lastSmsCode();
  const results = await Promise.all([
    call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code }, ip: '198.51.100.2' }),
    call('/auth/sms/sign-in', { json: { phone: MEMBER_PHONE, code }, ip: '198.51.100.3' })
  ]);
  expect(results.map(r => r.status).sort()).toEqual([200, 400]);

  for (const locale of ['fr', 'en', 'es'] as const) {
    const notice = securityNoticeEmail('phone-added', locale);
    expect(notice.html).toContain(`<html lang="${locale}"`);
    expect(notice.html).toContain(notice.text.split('\n')[0]!);
    expect(notice.text).not.toContain('\u2014');
  }
});
