/** Isomorphic Turnstile header and action contract shared with the sign-in client. */
export const TURNSTILE_HEADER = 'X-Turnstile-Token';

export const TURNSTILE_ACTIONS = {
  emailCode: 'sign-in-email',
  password: 'sign-in-password',
  smsCode: 'sign-in-sms'
} as const;

export type TurnstileAction = (typeof TURNSTILE_ACTIONS)[keyof typeof TURNSTILE_ACTIONS];
