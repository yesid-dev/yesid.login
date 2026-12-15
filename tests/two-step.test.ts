// Two-step verification and the optional password, through the real handler, Better Auth and the migrations.
import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHandler } from '../src/index.ts';
import type { Env } from '../src/env.ts';
import { CHALLENGE_HEADER } from '../src/auth/index.ts';
import { hashPassword, passwordBreached, verifyPassword } from '../src/auth/internal/password.ts';
import { confirmTwoStep, startTwoStep } from '../src/auth/internal/second-factor.ts';
import { currentStep, totpAt } from '../src/auth/internal/totp.ts';
import { createExecutionContext, createTestDb } from './d1.ts';
import { softwarePasskey } from './webauthn.ts';

const ORIGIN = 'https://login.test';
let db: Database;
let d1: D1Database;
let mail: { subject: string; text: string }[];
let breached = new Set<string>();
const { ctx, flush } = createExecutionContext();
const originalFetch = globalThis.fetch;
const env = () => ({
  DB: d1, BETTER_AUTH_SECRET: 'fixture-only-secret-with-at-least-32-characters', RESEND_API_KEY: 'fixture-only',
  EMAIL_FROM: 'login@example.test', ALERT_EMAIL: 'alerts@example.test', ASSETS: { fetch: () => new Response('asset') }
}) as unknown as Env;
const handler = createHandler(undefined, { codeFloorMs: 0 });

async function call(path: string, init: { token?: string; json?: unknown; method?: string; headers?: Record<string, string>; challenge?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('Authorization', 'Bearer ' + init.token);
  if (init.challenge) headers.set(CHALLENGE_HEADER, init.challenge);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  const response = await handler(new Request(ORIGIN + path, { method: init.method ?? (init.json === undefined ? 'GET' : 'POST'), headers, body: init.json === undefined ? undefined : JSON.stringify(init.json) }), env(), ctx);
  await flush();
  return response;
}
const lastCode = () => mail.at(-1)?.text.match(/\b\d{6}\b/)?.[0] ?? '';
const reply = async (response: Response) => `${response.status} ${await response.text()}`;
const sessions = () => (db.query('SELECT count(*) AS n FROM session').get() as { n: number }).n;

async function codeSignIn(email = 'member@example.test') {
  db.exec('DELETE FROM rateLimit');
  await call('/auth/api/email-otp/send-verification-otp', { json: { email, type: 'sign-in' } });
  return call('/auth/api/sign-in/email-otp', { json: { email, otp: lastCode() } });
}
async function signedIn() {
  const token = (await codeSignIn()).headers.get('set-auth-token')!;
  expect((await call('/auth/bind', { token, json: { slug: 'a' } })).status).toBe(200);
  return token;
}
async function confirmByEmail(token: string) {
  await call('/auth/api/email-otp/send-verification-otp', { token, json: { type: 'email-verification' }, headers: { 'X-Login-Purpose': 'security' } });
  return call('/auth/security/confirm', { token, json: { code: lastCode() } });
}
/** Turns two-step verification on and returns the app secret, the recovery codes and the step already used. */
async function enable(token: string) {
  expect((await confirmByEmail(token)).status).toBe(200);
  const started = await call('/auth/security/two-step', { token, json: {} });
  const { secret, uri } = await started.json() as { secret: string; uri: string };
  expect(uri).toStartWith('otpauth://totp/yesid.dev:member%40example.test?secret=' + secret);
  expect((await call('/auth/security/two-step/confirm', { token, json: { code: '000000' } })).status).toBe(400);
  const confirmed = await call('/auth/security/two-step/confirm', { token, json: { code: await totpAt(secret, currentStep()) } });
  const { recoveryCodes } = await confirmed.json() as { recoveryCodes: string[] };
  return { secret, recoveryCodes };
}

beforeEach(() => {
  mail = []; breached = new Set();
  ({ db, d1 } = createTestDb());
  db.exec(`INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES ('member','M','member@example.test',1,NULL,0,0);
    INSERT INTO site (slug,owner,repo,branch,label,installation_id) VALUES ('a','owner','a','main','Site A','fake-a');
    INSERT INTO membership (site_slug,user_id,role) VALUES ('a','member','owner')`);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === 'https://api.resend.com/emails') { const body = JSON.parse(String(init?.body)); mail.push({ subject: body.subject, text: body.text }); return Response.json({ id: 'sent' }); }
    if (url.startsWith('https://api.pwnedpasswords.com/range/')) {
      expect(new Headers(init?.headers).get('Add-Padding')).toBe('true');
      const prefix = url.slice(-5);
      return new Response([...breached].filter(hash => hash.startsWith(prefix)).map(hash => hash.slice(5) + ':42').concat('0000000000000000000000000000000000A:0').join('\r\n'));
    }
    throw Error('unexpected request');
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; db.close(); });

test('with two-step verification on, a code sign-in owes the app code, and its session works nowhere until then', async () => {
  const { secret, recoveryCodes } = await enable(await signedIn());
  expect(recoveryCodes).toHaveLength(10);
  const signIn = await codeSignIn();
  expect(signIn.status).toBe(200);
  expect(signIn.headers.get('X-Login-Second-Factor')).toBe('required');
  const pending = signIn.headers.get('set-auth-token')!;
  for (const [path, json] of [['/auth/sites', undefined], ['/auth/bind', { slug: 'a' }], ['/auth/api/get-session', undefined], ['/auth/security', undefined]] as const) {
    expect((await call(path, { token: pending, json })).status).toBe(401);
  }
  // The step used to turn it on cannot be replayed; the next one completes the sign-in.
  expect(await reply(await call('/auth/second-factor', { token: pending, json: { code: await totpAt(secret, currentStep()) } }))).toBe('400 {"message":"Invalid or expired code"}');
  expect((await call('/auth/second-factor', { token: pending, json: { code: await totpAt(secret, currentStep() + 1) } })).status).toBe(200);
  expect(await (await call('/auth/sites', { token: pending })).json()).toEqual([{ slug: 'a', label: 'Site A', role: 'owner' }]);
  expect((await call('/auth/second-factor', { token: pending, json: { code: recoveryCodes[0] } })).status).toBe(401);
});

test('a recovery code works once, and five wrong codes lock the step for everyone', async () => {
  const { secret, recoveryCodes } = await enable(await signedIn());
  const first = (await codeSignIn()).headers.get('set-auth-token')!;
  expect((await call('/auth/second-factor', { token: first, json: { code: recoveryCodes[3].toUpperCase().replace('-', ' ') } })).status).toBe(200);
  const second = (await codeSignIn()).headers.get('set-auth-token')!;
  expect((await call('/auth/second-factor', { token: second, json: { code: recoveryCodes[3] } })).status).toBe(400);
  for (let attempt = 0; attempt < 4; attempt += 1) await call('/auth/second-factor', { token: second, json: { code: '000000' } });
  const locked = await call('/auth/second-factor', { token: second, json: { code: await totpAt(secret, currentStep() + 1) } });
  expect(locked.status).toBe(429);
  db.exec('UPDATE totp_factor SET locked_until = unixepoch() - 1');
  expect((await call('/auth/second-factor', { token: second, json: { code: await totpAt(secret, currentStep() + 1) } })).status).toBe(200);
  expect((await call('/auth/bind', { token: second, json: { slug: 'a' } })).status).toBe(200);
  const summary = await (await call('/auth/security', { token: second })).json() as { recoveryLeft: number };
  expect(summary.recoveryLeft).toBe(9);
});

test('a pending session expires for the second step after ten minutes, and a finished one cannot reuse it', async () => {
  const { secret } = await enable(await signedIn());
  const token = (await codeSignIn()).headers.get('set-auth-token')!;
  db.exec("UPDATE session SET createdAt = datetime('now', '-11 minutes') WHERE second_factor_due = 1");
  expect((await call('/auth/second-factor', { token, json: { code: await totpAt(secret, currentStep() + 1) } })).status).toBe(401);
  expect((await call('/auth/second-factor', { json: { code: '123456' } })).status).toBe(401);
});

test('a passkey needs no second step, and with two-step on only the app confirms a security change', async () => {
  const token = await signedIn();
  const { secret } = await enable(token);
  db.exec('UPDATE session SET elevated_until = NULL');
  // The mailbox alone no longer confirms: a valid email code is refused, the app code is accepted.
  expect((await confirmByEmail(token)).status).toBe(400);
  expect((await call('/auth/security/confirm', { token, json: { code: await totpAt(secret, currentStep() + 1) } })).status).toBe(200);
  const key = await softwarePasskey('login.test', ORIGIN);
  const options = await call('/auth/api/passkey/generate-register-options', { token });
  const { challenge } = await options.json() as { challenge: string };
  expect((await call('/auth/api/passkey/verify-registration', { token, challenge: options.headers.get(CHALLENGE_HEADER)!, json: { response: await key.register(challenge) } })).status).toBe(200);
  const sign = await call('/auth/api/passkey/generate-authenticate-options');
  const signChallenge = (await sign.json() as { challenge: string }).challenge;
  const passkey = await call('/auth/api/passkey/verify-authentication', { challenge: sign.headers.get(CHALLENGE_HEADER)!, json: { response: await key.assert(signChallenge) } });
  expect(passkey.headers.get('X-Login-Second-Factor')).toBeNull();
  expect((await call('/auth/sites', { token: passkey.headers.get('set-auth-token')! })).status).toBe(200);
});

test('turning two-step off, renewing recovery codes and starting over all need a live confirmation', async () => {
  const token = await signedIn();
  const { secret } = await enable(token);
  expect((await call('/auth/security/two-step', { token, json: {} })).status).toBe(409);
  const renewed = await call('/auth/security/two-step/recovery-codes', { token, json: {} });
  expect(((await renewed.json()) as { recoveryCodes: string[] }).recoveryCodes).toHaveLength(10);
  db.exec('UPDATE session SET elevated_until = NULL');
  expect((await call('/auth/security/two-step', { token, method: 'DELETE' })).status).toBe(403);
  await call('/auth/security/confirm', { token, json: { code: await totpAt(secret, currentStep() + 1) } });
  expect((await call('/auth/security/two-step', { token, method: 'DELETE', headers: { 'X-Login-Language': 'en' } })).status).toBe(200);
  expect(mail.at(-1)?.subject).toBe('Two-step verification turned off');
  expect(db.query('SELECT (SELECT count(*) FROM totp_factor) + (SELECT count(*) FROM recovery_code) AS n').get()).toEqual({ n: 0 });
  expect((await codeSignIn()).headers.get('X-Login-Second-Factor')).toBeNull();
});

test('password hashes are salted PBKDF2 and malformed or foreign hashes never verify', async () => {
  const hash = await hashPassword('correct horse battery');
  expect(hash).toMatch(/^pbkdf2-sha256\$100000\$[A-Za-z0-9+/=]{24}\$[A-Za-z0-9+/=]{44}$/);
  expect(await hashPassword('correct horse battery')).not.toBe(hash);
  expect(await verifyPassword({ hash, password: 'correct horse battery' })).toBe(true);
  expect(await verifyPassword({ hash, password: 'correct horse batterY' })).toBe(false);
  for (const foreign of ['', 'scrypt$abc', hash.replace('100000', '1000000'), hash + '$x', hash.replace(/\$[^$]+$/, '$AAAA')]) {
    expect(await verifyPassword({ hash: foreign, password: 'correct horse battery' })).toBe(false);
  }
});

test('breach screening sends five hash characters with padding and lets the person through when the service is down', async () => {
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode('password1234')))].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  breached.add(digest);
  expect(await passwordBreached('password1234')).toBe('breached');
  expect(await passwordBreached('a much longer unbreached phrase')).toBe('clear');
  expect(await passwordBreached('anything', (async () => { throw Error('offline'); }) as unknown as typeof fetch)).toBe('unavailable');
});

test('a password is optional, screened, confirmed, and signs in with the same refusal for every failure', async () => {
  const token = await signedIn();
  const set = (password: string) => call('/auth/security/password', { token, method: 'PUT', json: { password } });
  expect((await set('a sound long passphrase')).status).toBe(403);
  await confirmByEmail(token);
  expect((await set('too short')).status).toBe(400);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode('breached passphrase')))].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  breached.add(digest);
  expect((await set('breached passphrase')).status).toBe(422);
  expect((await set('a sound long passphrase')).status).toBe(200);
  expect(mail.at(-1)?.subject).toBe('Mot de passe enregistré');
  expect(((await (await call('/auth/security', { token })).json()) as { password: boolean }).password).toBe(true);
  expect(db.query(`SELECT password LIKE 'pbkdf2-sha256$%' AS hashed FROM account WHERE "providerId" = 'credential'`).get()).toEqual({ hashed: 1 });

  const signIn = (email: string, password: string, extra = {}) => call('/auth/api/sign-in/email', { json: { email, password, ...extra } });
  const ok = await signIn('Member@Example.test', 'a sound long passphrase', { callbackURL: 'https://evil.test' });
  expect(ok.status).toBe(200);
  expect(ok.headers.get('set-auth-token')).toBeTruthy();
  expect(ok.headers.get('Location')).toBeNull();
  db.exec(`INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES ('codeonly','C','codeonly@example.test',1,NULL,0,0); INSERT INTO membership (site_slug,user_id,role) VALUES ('a','codeonly','it')`);
  const refusals = new Set([
    await reply(await signIn('member@example.test', 'wrong passphrase here')),
    await reply(await signIn('absent@example.test', 'a sound long passphrase')),
    await reply(await signIn('codeonly@example.test', 'a sound long passphrase')),
    await reply(await call('/auth/api/sign-in/email', { json: { email: 'member@example.test' } })),
    await reply(await signIn('member@example.test', 'x'.repeat(129)))
  ]);
  expect(refusals).toEqual(new Set(['400 {"message":"Invalid email or password"}']));
});

test('password attempts have a per-address budget that rotating addresses cannot reset, and replacing a password signs out other sessions', async () => {
  const token = await signedIn();
  await confirmByEmail(token);
  await call('/auth/security/password', { token, method: 'PUT', json: { password: 'a sound long passphrase' } });
  const other = (await codeSignIn()).headers.get('set-auth-token')!;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    db.exec('DELETE FROM rateLimit');
    await call('/auth/api/sign-in/email', { json: { email: 'member@example.test', password: 'wrong passphrase here' } });
  }
  db.exec('DELETE FROM rateLimit');
  expect((await call('/auth/api/sign-in/email', { json: { email: 'member@example.test', password: 'a sound long passphrase' } })).status).toBe(400);
  db.exec('DELETE FROM code_budget');
  const before = sessions();
  expect((await call('/auth/security/password', { token, method: 'PUT', json: { password: 'another sound passphrase' } })).status).toBe(200);
  expect(sessions()).toBe(1);
  expect(before).toBeGreaterThan(1);
  expect((await call('/auth/sites', { token: other })).status).toBe(401);
  expect((await call('/auth/sites', { token })).status).toBe(200);
});

test('a password sign-in also owes the second step, and removing the password ends password sign-in', async () => {
  const token = await signedIn();
  await enable(token);
  await call('/auth/security/password', { token, method: 'PUT', json: { password: 'a sound long passphrase' } });
  const signIn = () => call('/auth/api/sign-in/email', { json: { email: 'member@example.test', password: 'a sound long passphrase' } });
  const first = await signIn();
  expect(first.headers.get('X-Login-Second-Factor')).toBe('required');
  expect((await call('/auth/sites', { token: first.headers.get('set-auth-token')! })).status).toBe(401);
  expect((await call('/auth/security/password', { token, method: 'DELETE' })).status).toBe(200);
  expect((await signIn()).status).toBe(400);
});

// Regressions for the independent security review of #105.
test('a burst of simultaneous guesses gets no more than five tries before the lock', async () => {
  const { secret } = await enable(await signedIn());
  const pending = (await codeSignIn()).headers.get('set-auth-token')!;
  const valid = await totpAt(secret, currentStep() + 1);
  const statuses = (await Promise.all([...Array.from({ length: 19 }, () => '000000'), valid].map(code =>
    call('/auth/second-factor', { token: pending, json: { code } })))).map(response => response.status);
  expect(statuses.filter(status => status !== 429).length).toBeLessThanOrEqual(5);
  if (!statuses.includes(200)) expect((await call('/auth/sites', { token: pending })).status).toBe(401);
});

test('with two-step on, invitations are confirmed and Owners told only after the second step', async () => {
  const { secret } = await enable(await signedIn());
  db.exec(`INSERT INTO site (slug,owner,repo,branch,label,installation_id) VALUES ('b','owner','b','main','Site B','fake-b');
    INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES ('owner-b','O','owner-b@example.test',1,NULL,0,0);
    INSERT INTO membership (site_slug,user_id,role) VALUES ('b','owner-b','owner');
    INSERT INTO membership (site_slug,user_id,role,invited_at) VALUES ('b','member','employee',datetime('now'))`);
  const confirmed = () => db.query("SELECT confirmed_at IS NOT NULL AS confirmed FROM membership WHERE site_slug = 'b' AND user_id = 'member'").get();
  const ownerNotices = () => mail.filter(message => message.subject === 'Nouvelle personne sur votre site').length;
  const pending = (await codeSignIn()).headers.get('set-auth-token')!;
  expect(confirmed()).toEqual({ confirmed: 0 });
  expect(db.query('SELECT count(*) AS n FROM invitation_notice').get()).toEqual({ n: 0 });
  expect(ownerNotices()).toBe(0);
  expect((await call('/auth/second-factor', { token: pending, json: { code: await totpAt(secret, currentStep() + 1) } })).status).toBe(200);
  expect(confirmed()).toEqual({ confirmed: 1 });
  expect(ownerNotices()).toBe(1);
});

test('of two simultaneous confirmations only one stores recovery codes, and a restarted setup refuses the old code', async () => {
  const key = 'fixture-only-secret-with-at-least-32-characters';
  const first = (await startTwoStep(d1, key, 'member', 'member@example.test'))!;
  const code = await totpAt(first.secret, currentStep());
  const results = await Promise.all([confirmTwoStep(d1, key, 'member', code), confirmTwoStep(d1, key, 'member', code)]);
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(db.query('SELECT count(*) AS n FROM recovery_code').get()).toEqual({ n: 10 });

  db.exec("INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES ('fresh','F','fresh@example.test',1,NULL,0,0)");
  const old = (await startTwoStep(d1, key, 'fresh', 'fresh@example.test'))!;
  const oldCode = await totpAt(old.secret, currentStep());
  const restarted = (await startTwoStep(d1, key, 'fresh', 'fresh@example.test'))!;
  expect(restarted.secret).not.toBe(old.secret);
  expect(await confirmTwoStep(d1, key, 'fresh', oldCode)).toBeUndefined();
});

test('turning two-step on signs out the person’s older sessions', async () => {
  const token = await signedIn();
  const older = await signedIn();
  await enable(token);
  expect((await call('/auth/sites', { token: older })).status).toBe(401);
  expect((await call('/auth/sites', { token })).status).toBe(200);
});

test('a weakened or truncated hash never verifies, and a person holds one password row', async () => {
  const hash = await hashPassword('correct horse battery');
  const digest = hash.split('$')[3];
  expect(await verifyPassword({ hash: ['pbkdf2-sha256', '1', '', digest].join('$'), password: 'correct horse battery' })).toBe(false);
  const insert = `INSERT INTO account (id,"accountId","providerId","userId",password,"createdAt","updatedAt") VALUES (?,'member','credential','member','h','x','x')`;
  db.query(insert).run('one');
  expect(() => db.query(insert).run('two')).toThrow();
});
