import { claimBudget, clientIp, type Budget } from '../../budget/index.ts';
import type { Env } from '../../env.ts';

/** Every code request and code check takes at least this long, so its duration cannot reveal whether the address has an account. */
export const CODE_FLOOR_MS = 1000;

/**
 * Sign-in codes per address, whoever asks and whether or not it has an account, so rotating IP addresses can neither
 * flood one inbox nor keep replacing someone's code.
 */
export const CODE_BUDGET: Budget = { name: 'code-budget', hour: 5, day: 10 };
/** Password attempts per address. */
export const PASSWORD_BUDGET: Budget = { name: 'password-budget', hour: 10, day: 20 };
/** App, recovery and Confirmation codes checked per client IP, beside the per-person lockout. */
const CODE_CHECK_IP_BUDGET: Budget = { name: 'code-check-ip', hour: 30, day: 100 };
export const claimCodeCheck = (env: Env, request: Request) => claimBudget(env, CODE_CHECK_IP_BUDGET, clientIp(request));

/** Returns the value once at least the floor has passed since `started`. Waiting costs no CPU time in a Worker. */
export async function atLeast<T>(started: number, value: T, floor = CODE_FLOOR_MS): Promise<T> {
  const wait = floor - (Date.now() - started);
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  return value;
}
