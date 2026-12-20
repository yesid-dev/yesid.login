import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { z } from 'zod';
import { alertFailure, deliverMail, emailLanguage, securityNoticeEmail, type EmailLanguage } from '../../mail/index.ts';
import { atLeast, keyedDigest } from './code-requests.ts';
import type { Env } from '../../env.ts';
import { confirmInvitations, eligible } from '../../sites/index.ts';
import { maskPhone, normalizePhone } from '../../phone.ts';
import { denied, json } from '../../responses.ts';
import { markSecondStep } from './second-factor.ts';
import { CODE_TTL_SECONDS } from '../../shared.ts';
import { TURNSTILE_ACTIONS, verifyRequestTurnstile } from './turnstile.ts';
import type { SecurityMember, SmsAuth } from './types.ts';

const TELNYX_MESSAGES_URL = 'https://api.telnyx.com/v2/messages';
const DEFAULT_SMS_DAILY_CAP = 50;
const MAX_CODE_ATTEMPTS = 3;
/** Headroom under the 160-septet single-segment GSM-7 ceiling (aligned with Pauso). */
const SMS_MAX_CHARS = 155;
const CODE_TTL_MINUTES = Math.round(CODE_TTL_SECONDS / 60);
const IP_SEND_BUDGET = { bucket: 'ip-send', hour: 5, day: 20 } as const;
const PHONE_SEND_BUDGET = { bucket: 'phone-send', hour: 3, day: 5 } as const;
const PHONE_VERIFY_BUDGET = { bucket: 'phone-verify', hour: 10, day: 30 } as const;
const IP_VERIFY_BUDGET = { bucket: 'ip-verify', hour: 30, day: 100 } as const;
const ENROLL_VERIFY_BUDGET = { bucket: 'enroll-verify', hour: 10, day: 30 } as const;

/** Fail-closed: SMS works only when explicitly turned on with both Telnyx settings present. */
export const smsEnabled = (env: Pick<Env, 'SMS_SIGN_IN' | 'TELNYX_API_KEY' | 'TELNYX_FROM'>): boolean =>
  env.SMS_SIGN_IN === 'on' && Boolean(env.TELNYX_API_KEY?.trim()) && Boolean(env.TELNYX_FROM?.trim());

function smsDailyCap(env: Pick<Env, 'SMS_DAILY_CAP'>): number {
  const raw = env.SMS_DAILY_CAP?.trim();
  return raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : DEFAULT_SMS_DAILY_CAP;
}

/** Uniform 6-digit code from the CSPRNG, keeping leading zeros. */
function randomCode(): string {
  const limit = 4_294_000_000;
  const buf = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buf);
    value = buf[0]!;
  } while (value >= limit);
  return String(value % 1_000_000).padStart(6, '0');
}

export type SmsPurpose = 'sign-in' | 'enroll';

/**
 * Pure ASCII single-segment GSM-7 SMS templates (sign-in vs phone linking) with WebOTP autofill line.
 * Keeping every locale within ASCII printable characters + LF avoids UCS-2 70-char segment splits.
 */
export function smsMessage(code: string, language: EmailLanguage, host: string, purpose: SmsPurpose = 'sign-in'): string {
  if (!/^\d{6}$/.test(code)) throw new Error('An SMS code must be six digits');
  const lang = emailLanguage(language);
  const line = purpose === 'enroll'
    ? {
        fr: `yesid.dev : votre code pour lier ce numero est ${code}. Il expire dans ${CODE_TTL_MINUTES} minutes. Sinon, ignorez ce texto. STOP=arret`,
        en: `yesid.dev: your code to link this number is ${code}. It expires in ${CODE_TTL_MINUTES} minutes. Not you? Ignore this text. STOP=opt out`,
        es: `yesid.dev: tu codigo para vincular este numero es ${code}. Caduca en ${CODE_TTL_MINUTES} minutos. Si no fuiste tu, ignora esto. STOP=baja`
      }[lang]
    : {
        fr: `yesid.dev : votre code de connexion est ${code}. Il expire dans ${CODE_TTL_MINUTES} minutes. Ne le partagez pas. STOP=arret`,
        en: `yesid.dev: your sign-in code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes. Never share it. STOP=opt out`,
        es: `yesid.dev: tu codigo de acceso es ${code}. Caduca en ${CODE_TTL_MINUTES} minutos. No lo compartas. STOP=baja`
      }[lang];
  const body = `${line}\n\n@${host} #${code}`;
  if (!/^[\x0A\x20-\x7E]+$/.test(body) || body.length > SMS_MAX_CHARS) {
    throw new Error('SMS template exceeded single-segment ASCII GSM-7 bounds');
  }
  return body;
}

/** Sends one SMS through Telnyx with PII-free failure logs. */
async function postTelnyx(env: Pick<Env, 'TELNYX_API_KEY' | 'TELNYX_FROM'>, to: string, text: string): Promise<{ ok: true } | { ok: false; status?: number }> {
  try {
    const response = await fetch(TELNYX_MESSAGES_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${env.TELNYX_API_KEY!.trim()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ from: env.TELNYX_FROM!.trim(), to, text })
    });
    if (response.ok) return { ok: true };
    console.error('Telnyx SMS refused', response.status);
    return { ok: false, status: response.status };
  } catch {
    console.error('Telnyx SMS unavailable');
    return { ok: false };
  }
}

/** One atomic D1 budget claim, keyed by an HMAC digest so no phone number or IP enters `sms_budget`. */
async function claimSmsBudget(db: D1Database, secret: string, bucket: string, rawKey: string, limits: { hour?: number; day: number }): Promise<boolean> {
  const key = await keyedDigest(secret, 'sms-budget:' + bucket, rawKey);
  const statement = limits.hour === undefined
    ? db.prepare(`INSERT INTO sms_budget (bucket, key, started_at) SELECT ?1, ?2, unixepoch()
        WHERE (SELECT count(*) FROM sms_budget WHERE bucket = ?1 AND key = ?2 AND started_at > unixepoch() - 86400) < ?3
        RETURNING rowid`).bind(bucket, key, limits.day)
    : db.prepare(`INSERT INTO sms_budget (bucket, key, started_at) SELECT ?1, ?2, unixepoch()
        WHERE (SELECT count(*) FROM sms_budget WHERE bucket = ?1 AND key = ?2 AND started_at > unixepoch() - 3600) < ?3
          AND (SELECT count(*) FROM sms_budget WHERE bucket = ?1 AND key = ?2 AND started_at > unixepoch() - 86400) < ?4
        RETURNING rowid`).bind(bucket, key, limits.hour, limits.day);
  return !!await statement.first<{ rowid: number }>();
}

const clientIp = (request: Request): string => request.headers.get('cf-connecting-ip')?.trim() || 'unknown';

async function readJsonObject(request: Request): Promise<Record<string, unknown> | undefined> {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

async function storeCode(db: D1Database, secret: string, input: {
  purpose: 'sign-in' | 'enroll';
  keyRaw: string;
  userId: string;
  phone: string;
}): Promise<{ code: string; key: string; codeDigest: string }> {
  const code = randomCode();
  const key = await keyedDigest(secret, 'sms-code-' + input.purpose, input.keyRaw);
  const codeDigest = await keyedDigest(secret, 'sms-otp-' + input.purpose, `${input.userId}:${input.phone}:${code}`);
  // Plaintext phone numbers live only on user.phone_number; enrollment keeps the pending number encrypted.
  const phoneEncrypted = input.purpose === 'enroll' ? await symmetricEncrypt({ key: secret, data: input.phone }) : null;
  await db.prepare(`INSERT INTO sms_code (key, user_id, code_digest, phone_encrypted, attempts, expires_at)
    VALUES (?1, ?2, ?3, ?4, 0, unixepoch() + ?5)
    ON CONFLICT(key) DO UPDATE SET user_id = excluded.user_id, code_digest = excluded.code_digest,
      phone_encrypted = excluded.phone_encrypted, attempts = 0, expires_at = excluded.expires_at`)
    .bind(key, input.userId, codeDigest, phoneEncrypted, CODE_TTL_SECONDS).run();
  return { code, key, codeDigest };
}

async function consumeSignInCode(db: D1Database, secret: string, phoneInput: string, code: string): Promise<string | undefined> {
  const phone = normalizePhone(phoneInput);
  if (!phone || !/^\d{6}$/.test(code)) return undefined;
  const user = await db.prepare('SELECT id FROM user WHERE phone_number = ?').bind(phone).first<{ id: string }>();
  if (!user) return undefined;
  const key = await keyedDigest(secret, 'sms-code-sign-in', phone);
  // Claim an attempt before comparing so concurrent guesses cannot exceed MAX_CODE_ATTEMPTS.
  const claimed = await db.prepare(`UPDATE sms_code SET attempts = attempts + 1
    WHERE key = ?1 AND user_id = ?2 AND attempts < ?3 AND expires_at > unixepoch()`).bind(key, user.id, MAX_CODE_ATTEMPTS).run();
  if (claimed.meta.changes !== 1) return undefined;
  const digest = await keyedDigest(secret, 'sms-otp-sign-in', `${user.id}:${phone}:${code}`);
  const consumed = await db.prepare('DELETE FROM sms_code WHERE key = ?1 AND user_id = ?2 AND code_digest = ?3')
    .bind(key, user.id, digest).run();
  return consumed.meta.changes === 1 ? user.id : undefined;
}

async function consumeEnrollCode(db: D1Database, secret: string, userId: string, code: string): Promise<string | undefined> {
  if (!/^\d{6}$/.test(code)) return undefined;
  const key = await keyedDigest(secret, 'sms-code-enroll', userId);
  // Claim an attempt atomically before decrypting and comparing the digest.
  const row = await db.prepare(`UPDATE sms_code SET attempts = attempts + 1
    WHERE key = ?1 AND user_id = ?2 AND attempts < ?3 AND expires_at > unixepoch()
    RETURNING phone_encrypted`).bind(key, userId, MAX_CODE_ATTEMPTS).first<{ phone_encrypted: string | null }>();
  if (!row?.phone_encrypted) return undefined;
  let phone: string;
  try { phone = await symmetricDecrypt({ key: secret, data: row.phone_encrypted }); } catch { return undefined; }
  const digest = await keyedDigest(secret, 'sms-otp-enroll', `${userId}:${phone}:${code}`);
  const consumed = await db.prepare('DELETE FROM sms_code WHERE key = ?1 AND user_id = ?2 AND code_digest = ?3')
    .bind(key, userId, digest).run();
  return consumed.meta.changes === 1 ? phone : undefined;
}

/**
 * Server-only Better Auth endpoint for SMS sign-in: it verifies and consumes the pending code itself
 * before minting a session through `internalAdapter.createSession` and `setSessionCookie`, so the
 * `bearer` plugin signs `set-auth-token` and triggers `session_needs_site` and `session_second_factor` apply.
 */
export function smsSignInPlugin(db: D1Database | undefined, secret: string) {
  return {
    id: 'sms-sign-in',
    endpoints: {
      signInSms: createAuthEndpoint.serverOnly(
        {
          method: 'POST',
          body: z.object({ phone: z.string().max(32), code: z.string().max(16) })
        },
        async ctx => {
          const userId = db ? await consumeSignInCode(db, secret, ctx.body.phone, ctx.body.code) : undefined;
          const user = userId ? await ctx.context.internalAdapter.findUserById(userId) : null;
          if (!user) throw APIError.fromStatus('BAD_REQUEST', { message: 'Invalid or expired code' });
          const session = await ctx.context.internalAdapter.createSession(user.id);
          if (!session) throw APIError.fromStatus('INTERNAL_SERVER_ERROR');
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ user: { id: user.id } });
        }
      )
    }
  } satisfies BetterAuthPlugin;
}

/** Sends a code after budgets pass; swallows delivery errors into a throttled alert so replies stay uniform. */
async function sendSmsCode(request: Request, url: URL, env: Env, ctx: ExecutionContext, input: {
  purpose: 'sign-in' | 'enroll';
  keyRaw: string;
  userId: string;
  phone: string;
}): Promise<void> {
  const globalClaimed = await claimSmsBudget(env.DB, env.BETTER_AUTH_SECRET, 'global-send', 'global', { day: smsDailyCap(env) });
  if (!globalClaimed) {
    ctx.waitUntil(alertFailure(env, 'sms-cap'));
    return;
  }
  const issued = await storeCode(env.DB, env.BETTER_AUTH_SECRET, input);
  const text = smsMessage(issued.code, emailLanguage(request.headers.get('X-Login-Language')), url.host, input.purpose);
  const delivered = await postTelnyx(env, input.phone, text);
  if (!delivered.ok) {
    // Scoped rollback: a code re-issued concurrently survives.
    await env.DB.prepare('DELETE FROM sms_code WHERE key = ?1 AND code_digest = ?2').bind(issued.key, issued.codeDigest).run();
    ctx.waitUntil(alertFailure(env, 'sms-delivery', delivered.status));
  }
}

const sendInBackground = (...args: Parameters<typeof sendSmsCode>) =>
  sendSmsCode(...args).catch(error => console.error('SMS send failed', error instanceof Error ? error.name : 'unknown'));

/** Public sign-in SMS routes: `/auth/sms/send` and `/auth/sms/sign-in`, both held to the 1 s floor. */
export async function smsSignInRoute(
  request: Request,
  url: URL,
  env: Env,
  ctx: ExecutionContext,
  getAuth: () => SmsAuth,
  codeFloorMs: number
): Promise<Response> {
  if (!smsEnabled(env)) return denied('Not found', 404);
  if (request.method !== 'POST') return denied('Not allowed', 405);
  const started = Date.now();
  const body = await readJsonObject(request);

  if (url.pathname === '/auth/sms/send') {
    if (!await verifyRequestTurnstile(request, url, env, TURNSTILE_ACTIONS.smsCode)) {
      return atLeast(started, denied('Verification failed', 403), codeFloorMs);
    }
    const phone = normalizePhone(body?.phone);
    if (!phone) return atLeast(started, denied('Invalid phone number', 400), codeFloorMs);
    if (!await claimSmsBudget(env.DB, env.BETTER_AUTH_SECRET, IP_SEND_BUDGET.bucket, clientIp(request), IP_SEND_BUDGET)) {
      return atLeast(started, denied('Too many requests', 429), codeFloorMs);
    }
    if (!await claimSmsBudget(env.DB, env.BETTER_AUTH_SECRET, PHONE_SEND_BUDGET.bucket, phone, PHONE_SEND_BUDGET)) {
      return atLeast(started, json({ success: true }), codeFloorMs);
    }
    const person = await env.DB.prepare(`SELECT u.id FROM user u
      JOIN membership m ON m.user_id = u.id
      WHERE u.phone_number = ? AND ${eligible} LIMIT 1`).bind(phone).first<{ id: string }>();
    // In the background, like email codes: a Telnyx round trip must never make a known number answer slower.
    if (person) ctx.waitUntil(sendInBackground(request, url, env, ctx, { purpose: 'sign-in', keyRaw: phone, userId: person.id, phone }));
    return atLeast(started, json({ success: true }), codeFloorMs);
  }

  // `/auth/sms/sign-in`: every refusal reads identically.
  const refused = () => atLeast(started, denied('Invalid or expired code', 400), codeFloorMs);
  const phone = normalizePhone(body?.phone);
  const code = typeof body?.code === 'string' ? body.code : '';
  if (!phone || !/^\d{6}$/.test(code)) return refused();
  if (!await claimSmsBudget(env.DB, env.BETTER_AUTH_SECRET, IP_VERIFY_BUDGET.bucket, clientIp(request), IP_VERIFY_BUDGET)) {
    return atLeast(started, denied('Too many requests', 429), codeFloorMs);
  }
  if (!await claimSmsBudget(env.DB, env.BETTER_AUTH_SECRET, PHONE_VERIFY_BUDGET.bucket, phone, PHONE_VERIFY_BUDGET)) {
    return refused();
  }
  try {
    const result = await getAuth().api.signInSms({ body: { phone, code }, headers: new Headers(), returnHeaders: true });
    const token = result.headers.get('set-auth-token');
    if (!token) return refused();
    const reply = json({ success: true });
    reply.headers.set('set-auth-token', token);
    const marked = await markSecondStep(env.DB, reply);
    if (!marked.due && typeof result.response?.user?.id === 'string') {
      ctx.waitUntil(confirmInvitations(env, result.response.user.id));
    }
    return atLeast(started, marked.response, codeFloorMs);
  } catch (error) {
    if (!(error instanceof APIError && error.statusCode === 400)) {
      console.error('SMS sign-in failed', error instanceof Error ? error.name : 'unknown');
    }
    return refused();
  }
}

/** Account phone enrollment and removal (caller has verified bound session, flag on, and live Confirmation). */
export async function securityPhone(request: Request, url: URL, env: Env, ctx: ExecutionContext, member: SecurityMember, suffix: string): Promise<Response> {
  if (suffix === '/phone' && request.method === 'DELETE') {
    const [updated] = await env.DB.batch([
      env.DB.prepare('UPDATE user SET phone_number = NULL WHERE id = ? AND phone_number IS NOT NULL').bind(member.id),
      env.DB.prepare('DELETE FROM sms_code WHERE user_id = ?').bind(member.id)
    ]);
    return updated?.meta.changes ? json({ success: true }) : denied('Not found', 404);
  }
  if (request.method !== 'POST') return denied('Not allowed', 405);
  const body = await readJsonObject(request);

  if (suffix === '/phone') {
    const phone = normalizePhone(body?.phone);
    if (!phone) return denied('Invalid phone number', 400);
    if (!await claimSmsBudget(env.DB, env.BETTER_AUTH_SECRET, IP_SEND_BUDGET.bucket, clientIp(request), IP_SEND_BUDGET)) {
      return denied('Too many requests', 429);
    }
    if (!await claimSmsBudget(env.DB, env.BETTER_AUTH_SECRET, PHONE_SEND_BUDGET.bucket, phone, PHONE_SEND_BUDGET)) {
      return json({ success: true });
    }
    // Both outcomes finish in the background, so the reply's timing cannot say whether someone else uses the number.
    ctx.waitUntil((async () => {
      const taken = await env.DB.prepare('SELECT 1 FROM user WHERE phone_number = ?1 AND id <> ?2').bind(phone, member.id).first();
      if (!taken) return sendInBackground(request, url, env, ctx, { purpose: 'enroll', keyRaw: member.id, userId: member.id, phone });
      // Clear any earlier enrollment attempt so a stale code for another number cannot be confirmed.
      const key = await keyedDigest(env.BETTER_AUTH_SECRET, 'sms-code-enroll', member.id);
      await env.DB.prepare('DELETE FROM sms_code WHERE key = ?').bind(key).run();
    })().catch(error => console.error('SMS enrollment failed', error instanceof Error ? error.name : 'unknown')));
    return json({ success: true });
  }

  if (suffix === '/phone/confirm') {
    const code = typeof body?.code === 'string' ? body.code : '';
    if (!/^\d{6}$/.test(code)) return denied('Invalid or expired code', 400);
    if (!await claimSmsBudget(env.DB, env.BETTER_AUTH_SECRET, ENROLL_VERIFY_BUDGET.bucket, member.id, ENROLL_VERIFY_BUDGET)) {
      return denied('Invalid or expired code', 400);
    }
    const phone = await consumeEnrollCode(env.DB, env.BETTER_AUTH_SECRET, member.id, code);
    if (!phone) return denied('Invalid or expired code', 400);
    let saved = false;
    try {
      const [updated] = await env.DB.batch([
        env.DB.prepare(`UPDATE user SET phone_number = ?1 WHERE id = ?2
          AND NOT EXISTS (SELECT 1 FROM user WHERE phone_number = ?1 AND id <> ?2)`).bind(phone, member.id),
        env.DB.prepare('DELETE FROM sms_code WHERE user_id = ?').bind(member.id)
      ]);
      saved = updated?.meta.changes === 1;
    } catch {
      saved = false;
    }
    if (!saved) return denied('Invalid or expired code', 400);
    ctx.waitUntil(deliverMail(env, { to: member.email, ...securityNoticeEmail('phone-added', emailLanguage(request.headers.get('X-Login-Language'))) },
      { label: 'Security notice', alertKind: 'security-notice' }));
    return json({ success: true, phone: maskPhone(phone) });
  }

  return denied('Not found', 404);
}
