import { deliverMail } from './alerts.ts';
import type { createAuth } from './auth.ts';
import { emailLanguage, securityNoticeEmail } from './email.ts';
import type { Env } from './env.ts';
import { confirmInvitations } from './invitations.ts';
import { denied, json } from './responses.ts';
import { isElevated, PASSKEY_LIMIT, passkeyCount } from './security.ts';

type Auth = ReturnType<typeof createAuth>;
export interface PasskeyMember { id: string; email: string; sessionId?: string; siteSlug?: string | null }

export const PASSKEY_PATHS = new Set([
  '/passkey/generate-authenticate-options',
  '/passkey/verify-authentication',
  '/passkey/generate-register-options',
  '/passkey/verify-registration'
]);
/** Carries the ceremony's signed challenge both ways, because this service never accepts or sets cookies. */
export const CHALLENGE_HEADER = 'X-Login-Challenge';
const CHALLENGE_COOKIE = 'better-auth-passkey';
const NAME_LIMIT = 64;

const cookieName = async (auth: Auth) => (await auth.$context).createAuthCookie(CHALLENGE_COOKIE).name;

/**
 * Moves the plugin's signed challenge cookie into a header. The value is only a signed pointer to a five-minute,
 * single-use challenge: holding it proves nothing without the device's signature over that challenge.
 */
async function exposeChallenge(auth: Auth, response: Response): Promise<Response> {
  const name = await cookieName(auth);
  const value = response.headers.getSetCookie()
    .map(line => line.split(';', 1)[0]).find(pair => pair.startsWith(name + '='))?.slice(name.length + 1);
  const copy = new Response(response.body, response);
  copy.headers.delete('Set-Cookie');
  // A challenge is single-use and registration options name the person: never kept by a browser or shared cache.
  copy.headers.set('Cache-Control', 'no-store');
  if (response.ok && value) copy.headers.set(CHALLENGE_HEADER, value);
  return copy;
}

/** Rebuilds the request with only the challenge cookie, so no other cookie, least of all a session, can ride along. */
async function withChallenge(auth: Auth, request: Request, body: unknown): Promise<Request | undefined> {
  const value = request.headers.get(CHALLENGE_HEADER);
  if (!value || value.length > 256 || !/^[\w%.~+/=-]+$/.test(value)) return undefined;
  const headers = new Headers(request.headers);
  headers.delete(CHALLENGE_HEADER);
  headers.delete('Content-Length');
  headers.set('Cookie', `${await cookieName(auth)}=${value}`);
  headers.set('Content-Type', 'application/json');
  return new Request(new URL(request.url).origin + new URL(request.url).pathname, { method: 'POST', headers, body: JSON.stringify(body) });
}

const readBody = async (request: Request): Promise<Record<string, unknown> | undefined> => {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : undefined;
  } catch { return undefined; }
};

/** A name the person chose, kept short and free of control characters. */
function passkeyName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, NAME_LIMIT);
  return name || undefined;
}

/**
 * Passkey sign-in is open to anyone, like the code request, and every refusal reads the same. Registration needs a
 * session bound to a Site that confirmed it is the person in the last ten minutes, so a stolen token alone cannot
 * add a lasting way in. The database refuses a session to anyone without an eligible membership, so a passkey never
 * outlives its owner's access.
 */
export async function passkeyRoute(request: Request, subPath: string, env: Env, ctx: ExecutionContext, auth: Auth, member: PasskeyMember | undefined): Promise<Response> {
  const origin = new URL(request.url).origin;
  if (subPath === '/passkey/generate-authenticate-options' || subPath === '/passkey/generate-register-options') {
    if (request.method !== 'GET') return denied('Not allowed', 405);
    if (subPath === '/passkey/generate-register-options') {
      const refusal = await registrationRefusal(env, member);
      if (refusal) return refusal;
    }
    // No query string: the plugin's optional parameters serve flows this service does not offer.
    return exposeChallenge(auth, await auth.handler(new Request(origin + '/auth/api' + subPath, { headers: request.headers })));
  }
  if (request.method !== 'POST') return denied('Not allowed', 405);
  const body = await readBody(request);
  if (subPath === '/passkey/verify-authentication') {
    const bridged = body && await withChallenge(auth, request, { response: body.response });
    const response = bridged ? await auth.handler(bridged) : undefined;
    const token = response?.ok ? response.headers.get('set-auth-token') : null;
    if (!response || !token) return response?.status === 429 ? response : denied('Passkey not accepted', 400);
    // A user-verified passkey is already two factors, so this session owes no second step.
    await env.DB.prepare('UPDATE session SET second_factor_due = NULL WHERE token = ?').bind(token.split('.')[0]).run();
    const payload = await response.json().catch(() => null) as { user?: { id?: unknown } } | null;
    if (typeof payload?.user?.id === 'string') ctx.waitUntil(confirmInvitations(env, payload.user.id));
    const reply = json({ success: true });
    reply.headers.set('set-auth-token', token);
    return reply;
  }
  const refusal = await registrationRefusal(env, member);
  if (refusal) return refusal;
  // Only the attestation and a name pass: the plugin's createSession option would mint a second session.
  const bridged = body && await withChallenge(auth, request, { response: body.response, name: passkeyName(body.name) });
  const response = bridged ? await auth.handler(bridged) : undefined;
  if (response?.ok) {
    // A lasting new way in: the mailbox hears of it at once, so an addition nobody asked for cannot stay silent.
    ctx.waitUntil(deliverMail(env, { to: member!.email, ...securityNoticeEmail('passkey-added', emailLanguage(request.headers.get('X-Login-Language'))) },
      { label: 'Security notice', alertKind: 'security-notice' }));
    return json({ success: true });
  }
  return response?.status === 429 ? response : denied('Passkey not added', 400);
}

async function registrationRefusal(env: Env, member: PasskeyMember | undefined): Promise<Response | undefined> {
  if (!member?.sessionId) return denied('Sign in required', 401);
  if (!member.siteSlug) return denied('Not allowed', 403);
  if (!await isElevated(env.DB, member.sessionId)) return denied('Confirmation required', 403);
  if (await passkeyCount(env.DB, member.id) >= PASSKEY_LIMIT) return denied('Passkey limit reached', 409);
}
