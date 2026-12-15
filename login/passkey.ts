import { startAuthentication, startRegistration, WebAuthnAbortService } from '@simplewebauthn/browser';
import type { FetchLike } from './step.ts';

/** Same name as the Worker's header: the signed challenge travels here, never in a cookie. */
const CHALLENGE = 'X-Login-Challenge';

export type PasskeyOutcome = { token: string } | 'cancelled' | 'refused' | 'rate' | 'failed';
export interface WebAuthnPort {
  authenticate: typeof startAuthentication;
  register: typeof startRegistration;
  cancel: () => void;
}
export const browserWebAuthn: WebAuthnPort = {
  authenticate: options => startAuthentication(options),
  register: options => startRegistration(options),
  cancel: () => WebAuthnAbortService.cancelCeremony()
};

/** Whether this browser can use passkeys at all. Read once, synchronously, so the page never reflows for it. */
export const passkeysAvailable = () => typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function';

/** Closing the prompt, a timeout and starting another ceremony are the person's choices, not failures. */
function cancelled(error: unknown): boolean {
  const named = (value: unknown) => (value as { name?: unknown } | null)?.name;
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'ERROR_CEREMONY_ABORTED' || named(error) === 'AbortError' || named(error) === 'NotAllowedError'
    || named((error as { cause?: unknown } | null)?.cause) === 'NotAllowedError';
}

/**
 * One passkey sign-in. With `autofill`, the browser offers saved passkeys in the email field's suggestions and
 * the promise waits until the person picks one or the ceremony is cancelled. Until the person picks one, nothing
 * has been asked of them, so an autofill that cannot start reads as cancelled and stays silent.
 */
export async function passkeySignIn(fetch: FetchLike, webAuthn: WebAuthnPort, autofill = false): Promise<PasskeyOutcome> {
  let options: Response;
  try { options = await fetch('/auth/api/passkey/generate-authenticate-options'); } catch { return autofill ? 'cancelled' : 'failed'; }
  const challenge = options.headers.get(CHALLENGE);
  if (!options.ok || !challenge) return autofill ? 'cancelled' : options.status === 429 ? 'rate' : 'failed';
  let response: unknown;
  try { response = await webAuthn.authenticate({ optionsJSON: await options.json(), useBrowserAutofill: autofill }); }
  catch (error) { return cancelled(error) ? 'cancelled' : 'failed'; }
  let verified: Response;
  try {
    verified = await fetch('/auth/api/passkey/verify-authentication', {
      method: 'POST', headers: { 'Content-Type': 'application/json', [CHALLENGE]: challenge }, body: JSON.stringify({ response })
    });
  } catch { return 'failed'; }
  if (verified.status === 429) return 'rate';
  const token = verified.ok ? verified.headers.get('set-auth-token') : null;
  return token ? { token } : verified.status === 400 ? 'refused' : 'failed';
}

export type RegistrationOutcome = 'added' | 'cancelled' | 'confirm' | 'limit' | 'signIn' | 'rate' | 'failed';

/** Adds a passkey for the signed-in person. The session must have confirmed it is them in the last ten minutes. */
export async function addPasskey(fetch: FetchLike, webAuthn: WebAuthnPort, token: string, language?: string): Promise<RegistrationOutcome> {
  const auth = { Authorization: 'Bearer ' + token };
  let options: Response;
  try { options = await fetch('/auth/api/passkey/generate-register-options', { headers: auth }); } catch { return 'failed'; }
  const refusal = registrationRefusal(options);
  if (refusal) return refusal;
  const challenge = options.headers.get(CHALLENGE);
  if (!challenge) return 'failed';
  let response: unknown;
  try { response = await webAuthn.register({ optionsJSON: await options.json() }); }
  catch (error) { return cancelled(error) ? 'cancelled' : 'failed'; }
  let verified: Response;
  try {
    verified = await fetch('/auth/api/passkey/verify-registration', {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', [CHALLENGE]: challenge, ...(language ? { 'X-Login-Language': language } : {}) }, body: JSON.stringify({ response })
    });
  } catch { return 'failed'; }
  return registrationRefusal(verified) ?? 'added';
}

function registrationRefusal(response: Response): RegistrationOutcome | undefined {
  if (response.ok) return undefined;
  if (response.status === 401) return 'signIn';
  if (response.status === 403) return 'confirm';
  if (response.status === 409) return 'limit';
  if (response.status === 429) return 'rate';
  return 'failed';
}
