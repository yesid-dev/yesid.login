import { passkey } from '@better-auth/passkey';
import { deliverMail } from './alerts.ts';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { bearer, emailOTP } from 'better-auth/plugins';
import { emailLanguage, emailTheme, passcodeEmail, type EmailLanguage, type EmailTheme } from './email.ts';
import type { Env } from './env.ts';
import { hashPassword, PASSWORD_MAX, PASSWORD_MIN, verifyPassword } from './password.ts';
import { CODE_TTL_SECONDS } from './shared.ts';
import { hasSite } from './sites.ts';
import { smsSignInPlugin } from './sms.ts';

export const AUTH_BASE_PATH = '/auth/api';

const SESSION_SECONDS = 8 * 60 * 60;
const TEN_MINUTES = 10 * 60;

type SendCode = (email: string, code: string, type: string) => void;

interface AuthInput {
  database: BetterAuthOptions['database'];
  origin: string;
  secret: string;
  sendCode: SendCode;
  smsDb?: D1Database;
}

/**
 * Only people already in the database can sign in: by a short-lived hashed code, a passkey, or a password they chose
 * to add. These settings are not Better Auth's defaults: by default it stores codes in plain text and signs up strangers.
 */
export const authOptions = ({ database, origin, secret, sendCode, smsDb }: AuthInput) => ({
  database,
  secret,
  baseURL: origin,
  basePath: AUTH_BASE_PATH,
  trustedOrigins: [origin],
  // A password is optional and set only from Account; no sign-up, no reset by link (a code always signs in instead).
  emailAndPassword: {
    enabled: true, disableSignUp: true, autoSignIn: false, minPasswordLength: PASSWORD_MIN, maxPasswordLength: PASSWORD_MAX,
    password: { hash: hashPassword, verify: verifyPassword }
  },
  session: { expiresIn: SESSION_SECONDS, updateAge: SESSION_SECONDS },
  // The schema comes from our own migrations, so the library need not inspect the database on every request.
  advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] }, database: { validateSchema: false } },
  // The library's own logs can carry an error's message, and with it an address. Only kinds reach ours.
  logger: { log: level => console.error('Auth library message', level) },
  // Unexpected errors go to our handler, which logs only their kind; expected ones still become replies.
  onAPIError: { throw: true },
  rateLimit: {
    enabled: true,
    storage: 'database',
    customRules: {
      '/email-otp/request-email-change': { window: TEN_MINUTES, max: 5 },
      '/email-otp/change-email': { window: TEN_MINUTES, max: 10 },
      '/email-otp/send-verification-otp': { window: TEN_MINUTES, max: 5 },
      '/sign-in/email-otp': { window: TEN_MINUTES, max: 10 },
      '/email-otp/check-verification-otp': { window: TEN_MINUTES, max: 10 },
      '/email-otp/verify-email': { window: TEN_MINUTES, max: 10 },
      '/passkey/generate-authenticate-options': { window: TEN_MINUTES, max: 20 },
      '/passkey/verify-authentication': { window: TEN_MINUTES, max: 10 },
      '/passkey/generate-register-options': { window: TEN_MINUTES, max: 10 },
      '/passkey/verify-registration': { window: TEN_MINUTES, max: 10 },
      '/sign-in/email': { window: TEN_MINUTES, max: 10 }
    }
  },
  databaseHooks: { session: { create: { before: async session => ({ data: { ...session, ipAddress: '', userAgent: '' } }) } } },
  plugins: [
    // Signed tokens only, so reading the session table is not enough to sign in.
    bearer({ requireSignature: true }),
    emailOTP({
      disableSignUp: true,
      storeOTP: 'hashed',
      expiresIn: CODE_TTL_SECONDS,
      allowedAttempts: 3,
      changeEmail: { enabled: true, verifyCurrentEmail: true },
      async sendVerificationOTP({ email, otp, type }) {
        sendCode(email, otp, type);
      }
    }),
    // Bound to this exact host: a passkey made here never answers for another site, not even a sibling subdomain.
    // Discoverable and user-verified, so a passkey alone is a phishing-resistant sign-in with two factors.
    passkey({
      rpID: new URL(origin).hostname,
      rpName: 'yesid.dev',
      origin,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
    }),
    smsSignInPlugin(smsDb, secret)
  ]
}) satisfies BetterAuthOptions;

/** Unexpected library errors still become a plain 500, as before, but only their kind reaches the logs. */
export const createAuth = (input: AuthInput) => {
  const auth = betterAuth(authOptions(input));
  const handler = auth.handler;
  auth.handler = async (request: Request) => {
    try { return await handler(request); }
    catch (error) {
      console.error('Auth library error', error instanceof Error ? error.name : 'unknown');
      return new Response(null, { status: 500 });
    }
  };
  return auth;
};

/** Sends a code only to someone with a Site. The caller sees the same reply either way. */
export async function deliverCode(env: Env, email: string, code: string, language: EmailLanguage, theme: EmailTheme = 'dark'): Promise<void> {
  if (await hasSite(env.DB, email)) {
    await deliverMail(env, { to: email, ...passcodeEmail(code, language, theme, 'sign-in') }, { label: 'Resend email', alertKind: 'code-email' });
  }
}

export function codeDelivery(request: Request, env: Env, ctx: ExecutionContext): SendCode {
  const language = emailLanguage(request.headers.get('X-Login-Language'));
  const theme = emailTheme(request.headers.get('X-Login-Theme'));
  // The same current-address code confirms an email change or a security change; only its wording differs.
  const current = request.headers.get('X-Login-Purpose') === 'security' ? 'security' : 'account';
  return (email, code, type) => ctx.waitUntil(type === 'change-email' || type === 'email-verification'
    ? deliverMail(env, { to: email, ...passcodeEmail(code, language, theme, type === 'change-email' ? 'account' : current) }, { label: 'Resend email', alertKind: 'code-email' })
    : deliverCode(env, email, code, language, theme));
}
