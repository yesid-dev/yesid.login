// Passkeys and the security confirmation, through the real handler, Better Auth, its passkey plugin and the migrations.
import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHandler } from '../src/index.ts';
import type { Env } from '../src/env.ts';
import { CHALLENGE_HEADER } from '../src/auth/index.ts';
import { createExecutionContext, createTestDb } from './d1.ts';
import { softwarePasskey } from './webauthn.ts';

const ORIGIN = 'https://login.test';
let db: Database;
let d1: D1Database;
let mail: { to: string; subject: string; text: string }[];
const { ctx, flush } = createExecutionContext();
const originalFetch = globalThis.fetch;
const env = () => ({
  DB: d1, BETTER_AUTH_SECRET: 'fixture-only-secret-with-at-least-32-characters', RESEND_API_KEY: 'fixture-only',
  EMAIL_FROM: 'login@example.test', ALERT_EMAIL: 'alerts@example.test', ASSETS: { fetch: () => new Response('asset') }
}) as unknown as Env;
const handler = createHandler(undefined, { codeFloorMs: 0 });

async function call(path: string, init: RequestInit & { token?: string; challenge?: string; json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('Authorization', 'Bearer ' + init.token);
  if (init.challenge) headers.set(CHALLENGE_HEADER, init.challenge);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  const response = await handler(new Request(ORIGIN + path, { method: init.method ?? (init.json === undefined ? 'GET' : 'POST'), headers, body: init.json === undefined ? undefined : JSON.stringify(init.json) }), env(), ctx);
  await flush();
  return response;
}
const lastCode = () => mail.at(-1)?.text.match(/\b\d{6}\b/)?.[0] ?? '';

async function signInByCode(email = 'member@example.test') {
  await call('/auth/api/email-otp/send-verification-otp', { json: { email, type: 'sign-in' } });
  const response = await call('/auth/api/sign-in/email-otp', { json: { email, otp: lastCode() } });
  const token = response.headers.get('set-auth-token')!;
  expect((await call('/auth/bind', { token, json: { slug: 'a' } })).status).toBe(200);
  return token;
}
async function confirm(token: string) {
  const sent = await call('/auth/api/email-otp/send-verification-otp', { token, json: { type: 'email-verification' }, headers: { 'X-Login-Purpose': 'security', 'X-Login-Language': 'en' } });
  expect(sent.status).toBe(200);
  return call('/auth/security/confirm', { token, json: { code: lastCode() } });
}
async function register(token: string, key: Awaited<ReturnType<typeof softwarePasskey>>, name?: unknown) {
  const options = await call('/auth/api/passkey/generate-register-options', { token });
  expect(options.status).toBe(200);
  const { challenge } = await options.json() as { challenge: string };
  return call('/auth/api/passkey/verify-registration', { token, challenge: options.headers.get(CHALLENGE_HEADER)!, json: { response: await key.register(challenge), name, createSession: true } });
}
async function passkeySignIn(key: Awaited<ReturnType<typeof softwarePasskey>>, origin?: string) {
  const options = await call('/auth/api/passkey/generate-authenticate-options');
  const { challenge } = await options.json() as { challenge: string };
  const header = options.headers.get(CHALLENGE_HEADER)!;
  return { header, response: await call('/auth/api/passkey/verify-authentication', { challenge: header, json: { response: await key.assert(challenge, origin) } }) };
}

beforeEach(() => {
  mail = [];
  ({ db, d1 } = createTestDb());
  db.exec(`INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES ('member','M','member@example.test',1,NULL,0,0);
    INSERT INTO site (slug,owner,repo,branch,label,installation_id) VALUES ('a','owner','a','main','Site A','fake-a');
    INSERT INTO membership (site_slug,user_id,role) VALUES ('a','member','owner')`);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) !== 'https://api.resend.com/emails') throw Error('unexpected request');
    const body = JSON.parse(String(init?.body));
    mail.push({ to: body.to, subject: body.subject, text: body.text });
    return Response.json({ id: 'sent' });
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; db.close(); });

test('adding a passkey needs a confirmation code from the current address, then it signs in on its own', async () => {
  const token = await signInByCode();
  const key = await softwarePasskey('login.test', ORIGIN);
  const early = await call('/auth/api/passkey/generate-register-options', { token });
  expect(early.status).toBe(403);
  expect(await early.json()).toEqual({ message: 'Confirmation required' });

  expect((await call('/auth/security/confirm', { token, json: { code: '000000' } })).status).toBe(400);
  const confirmed = await confirm(token);
  expect(confirmed.status).toBe(200);
  expect(mail.at(-1)).toMatchObject({ to: 'member@example.test', subject: expect.stringContaining('Your security code') });

  const sessions = (db.query('SELECT count(*) AS n FROM session').get() as { n: number }).n;
  const added = await register(token, key, ' Laptop\u0000‮ ');
  expect(added.status).toBe(200);
  expect(added.headers.get('set-auth-token')).toBeNull();
  // The plugin's createSession option is dropped, so registering never mints another session.
  expect(db.query('SELECT count(*) AS n FROM session').get()).toEqual({ n: sessions });
  expect(db.query('SELECT name, "userId" AS userId FROM passkey').get()).toEqual({ name: 'Laptop', userId: 'member' });
  // Review finding: a new way in is announced to the current address at once.
  expect(mail.at(-1)).toMatchObject({ to: 'member@example.test', subject: 'Clé d’accès ajoutée' });

  const { response } = await passkeySignIn(key);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(response.headers.get('set-auth-token')).toBeTruthy();
  expect(response.headers.get('Set-Cookie')).toBeNull();
  const sites = await call('/auth/sites', { token: response.headers.get('set-auth-token')! });
  expect(await sites.json()).toEqual([{ slug: 'a', label: 'Site A', role: 'owner' }]);
});

test('challenges are never cached, and the confirmation passes no cookie or token to the library', async () => {
  const token = await signInByCode();
  const sign = await call('/auth/api/passkey/generate-authenticate-options');
  expect(sign.headers.get('Cache-Control')).toBe('no-store');
  await confirm(token);
  const register = await call('/auth/api/passkey/generate-register-options', { token });
  expect(register.headers.get('Cache-Control')).toBe('no-store');
  // A stray cookie must not reach the internal check (production enables an origin check whenever one is present).
  await call('/auth/api/email-otp/send-verification-otp', { token, json: { type: 'email-verification' }, headers: { 'X-Login-Purpose': 'security' } });
  expect((await call('/auth/security/confirm', { token, json: { code: lastCode() }, headers: { Cookie: 'stray=1' } })).status).toBe(200);
});

test('every refused passkey sign-in reads the same, and a challenge works once', async () => {
  const token = await signInByCode();
  const key = await softwarePasskey('login.test', ORIGIN);
  await confirm(token);
  expect((await register(token, key)).status).toBe(200);

  const replies: string[] = [];
  const reply = async (response: Response) => replies.push(`${response.status} ${await response.text()}`);
  const stranger = await softwarePasskey('login.test', ORIGIN);
  await reply((await passkeySignIn(stranger)).response);
  await reply((await passkeySignIn(key, 'https://evil.test')).response);
  const options = await call('/auth/api/passkey/generate-authenticate-options');
  const { challenge } = await options.json() as { challenge: string };
  await reply(await call('/auth/api/passkey/verify-authentication', { json: { response: await key.assert(challenge) } }));
  await reply(await call('/auth/api/passkey/verify-authentication', { challenge: 'forged.value', json: { response: await key.assert(challenge) } }));
  const used = await passkeySignIn(key);
  expect(used.response.status).toBe(200);
  await reply(await call('/auth/api/passkey/verify-authentication', { challenge: used.header, json: { response: await key.assert(challenge) } }));
  expect(new Set(replies)).toEqual(new Set(['400 {"message":"Passkey not accepted"}']));
});

test('a passkey stops working once its owner has no Site left', async () => {
  const token = await signInByCode();
  const key = await softwarePasskey('login.test', ORIGIN);
  await confirm(token);
  await register(token, key);
  db.exec("DELETE FROM membership WHERE user_id = 'member'");
  db.exec('DELETE FROM session');
  const { response } = await passkeySignIn(key);
  expect(response.status).toBe(400);
  expect(response.headers.get('set-auth-token')).toBeNull();
  expect(db.query('SELECT count(*) AS n FROM session').get()).toEqual({ n: 0 });
});

test('security changes need a bound session and a live confirmation, and only touch the person’s own passkeys', async () => {
  const token = await signInByCode();
  const key = await softwarePasskey('login.test', ORIGIN);
  await confirm(token);
  await register(token, key);
  const summary = await call('/auth/security', { token });
  const body = await summary.json() as { email: string; confirmedFor: number; passkeys: { id: string; name: string | null; backedUp: boolean }[] };
  expect(body).toMatchObject({ email: 'member@example.test', passkeys: [{ name: null, backedUp: false }] });
  expect(body.confirmedFor).toBeGreaterThan(500);
  expect(JSON.stringify(body)).not.toContain('publicKey');

  db.exec(`INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES ('other','O','other@example.test',1,NULL,0,0);
    INSERT INTO passkey (id,"publicKey","userId","credentialID",counter,"deviceType","backedUp") VALUES ('theirs','k','other','c',0,'singleDevice',0)`);
  expect((await call('/auth/security/passkeys/theirs', { token, method: 'DELETE' })).status).toBe(404);
  db.exec('UPDATE session SET elevated_until = unixepoch() - 1');
  const id = body.passkeys[0].id;
  expect((await call('/auth/security/passkeys/' + id, { token, method: 'DELETE' })).status).toBe(403);
  await confirm(token);
  expect((await call('/auth/security/passkeys/' + id, { token, method: 'DELETE' })).status).toBe(200);
  expect(db.query('SELECT id FROM passkey').all()).toEqual([{ id: 'theirs' }]);

  expect((await call('/auth/security')).status).toBe(401);
  db.exec("UPDATE session SET site_slug = NULL");
  expect((await call('/auth/security', { token })).status).toBe(403);
  expect((await call('/auth/api/passkey/generate-register-options', { token })).status).toBe(403);
});

test('a person holds at most ten passkeys, even if the Worker check is raced', async () => {
  const token = await signInByCode();
  await confirm(token);
  for (let index = 0; index < 10; index += 1) expect((await register(token, await softwarePasskey('login.test', ORIGIN))).status).toBe(200);
  const refused = await call('/auth/api/passkey/generate-register-options', { token });
  expect(refused.status).toBe(409);
  expect(() => db.exec(`INSERT INTO passkey (id,"publicKey","userId","credentialID",counter,"deviceType","backedUp") VALUES ('x','k','member','x',0,'singleDevice',0)`)).toThrow('passkey_cap');
});

test('the security code wording follows the purpose, and a sign-in code request cannot ask for it', async () => {
  const token = await signInByCode();
  await call('/auth/api/email-otp/send-verification-otp', { token, json: { type: 'email-verification' }, headers: { 'X-Login-Purpose': 'security', 'X-Login-Language': 'fr' } });
  expect(mail.at(-1)?.subject).toStartWith('Votre code de sécurité');
  await call('/auth/api/email-otp/send-verification-otp', { token, json: { type: 'email-verification' }, headers: { 'X-Login-Language': 'fr' } });
  expect(mail.at(-1)?.subject).toStartWith('Votre code pour changer de courriel');
  db.exec('DELETE FROM verification');
  expect((await call('/auth/security/confirm', { token, json: { code: '123456' } })).status).toBe(400);
});
