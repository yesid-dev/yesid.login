// Adoption seam: a future `@yesid/auth` package replaces the internals behind this entry point.
export { authOptions, createAuth } from './internal/auth.ts';
export { CODE_FLOOR_MS, claimCode, keyedDigest } from './internal/code-requests.ts';
export { CHALLENGE_HEADER } from './internal/passkeys.ts';
export { buildRequestAuth, resolveSessionMember, routeAuth, type AuthFactory, type AuthRouteOptions } from './internal/route.ts';
export { smsEnabled } from './internal/sms.ts';
export { turnstileSiteKey } from './internal/turnstile.ts';
export type { SessionLookup, SessionMember } from './internal/types.ts';
