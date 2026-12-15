/** The header and action names the sign-in client sends; tests/turnstile-client.test.ts pins login/turnstile.ts to them. */
export const TURNSTILE_HEADER = 'X-Turnstile-Token';

export const TURNSTILE_ACTIONS = {
  emailCode: 'sign-in-email',
  password: 'sign-in-password',
  smsCode: 'sign-in-sms'
} as const;

export type TurnstileAction = (typeof TURNSTILE_ACTIONS)[keyof typeof TURNSTILE_ACTIONS];

/**
 * Pure Cloudflare Turnstile verifier, isolated for extraction into `@yesid/auth`.
 * Fails closed on any missing input, non-2xx reply, timeout, network error,
 * wrong hostname, or wrong action. Never logs tokens or secrets.
 */
export const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_TIMEOUT_MS = 3_000;
const MAX_TOKEN_LENGTH = 2048;

export type TurnstileFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface TurnstileEnv {
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

export interface VerifyTurnstileInput {
  secret: string;
  token: string | null | undefined;
  remoteIp?: string | null;
  expectedHostname: string;
  expectedAction: string;
  fetch?: TurnstileFetch;
  timeoutMs?: number;
}

/** Returns the public site key only when both site key and secret are non-empty. */
export function turnstileSiteKey(env: TurnstileEnv): string | undefined {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim();
  const secretKey = env.TURNSTILE_SECRET_KEY?.trim();
  return siteKey && secretKey ? siteKey : undefined;
}

export const turnstileEnabled = (env: TurnstileEnv): boolean => Boolean(turnstileSiteKey(env));

/** Verifies a single-use Turnstile token against Cloudflare Siteverify, failing closed on any mismatch or error. */
export async function verifyTurnstile(input: VerifyTurnstileInput): Promise<boolean> {
  const secret = input.secret.trim();
  const token = input.token?.trim() ?? '';
  const expectedHostname = input.expectedHostname.trim().toLowerCase();
  const expectedAction = input.expectedAction.trim();
  if (!secret || !token || token.length > MAX_TOKEN_LENGTH || !expectedHostname || !expectedAction) {
    return false;
  }

  const body = new FormData();
  body.set('secret', secret);
  body.set('response', token);
  const remoteIp = input.remoteIp?.trim();
  if (remoteIp) body.set('remoteip', remoteIp);

  const fetchImpl = input.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = input.timeoutMs ?? TURNSTILE_TIMEOUT_MS;

  try {
    const response = await fetchImpl(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) return false;
    const result = await response.json() as { success?: unknown; hostname?: unknown; action?: unknown } | null;
    if (!result || typeof result !== 'object' || result.success !== true) return false;
    if (typeof result.hostname !== 'string' || result.hostname.trim().toLowerCase() !== expectedHostname) return false;
    if (typeof result.action !== 'string' || result.action.trim() !== expectedAction) return false;
    return true;
  } catch {
    return false;
  }
}

/** Verifies the request's `X-Turnstile-Token` header when Turnstile is enabled; passes through when off. */
export async function verifyRequestTurnstile(
  request: Request,
  url: URL,
  env: TurnstileEnv,
  expectedAction: TurnstileAction,
  fetchImpl?: TurnstileFetch
): Promise<boolean> {
  if (!turnstileEnabled(env)) return true;
  return verifyTurnstile({
    secret: env.TURNSTILE_SECRET_KEY!,
    token: request.headers.get(TURNSTILE_HEADER),
    remoteIp: request.headers.get('cf-connecting-ip'),
    expectedHostname: url.hostname,
    expectedAction,
    fetch: fetchImpl
  });
}
