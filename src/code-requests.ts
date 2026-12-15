/** Every code request and code check takes at least this long, so its duration cannot reveal whether the address has an account. */
export const CODE_FLOOR_MS = 1000;
/** Sign-in codes per address: 5 an hour and 10 a day. Password attempts per address: 10 an hour and 20 a day. */
export const CODE_BUDGET = { domain: 'code-budget', hour: 5, day: 10 } as const;
export const PASSWORD_BUDGET = { domain: 'password-budget', hour: 10, day: 20 } as const;
/** App, recovery and Confirmation codes checked per client IP: 30 an hour and 100 a day, beside the per-person lockout. */
export const CODE_CHECK_IP_BUDGET = { domain: 'code-check-ip', hour: 30, day: 100 } as const;
export const claimCodeCheck = (db: D1Database, secret: string, request: Request) =>
  claimCode(db, secret, request.headers.get('cf-connecting-ip') ?? 'unknown', CODE_CHECK_IP_BUDGET);
type Budget = { domain: string; hour: number; day: number };

let cachedSecret = '';
let cachedKey: Promise<CryptoKey> | undefined;

function hmacKey(secret: string): Promise<CryptoKey> {
  if (secret === cachedSecret && cachedKey) return cachedKey;
  cachedSecret = secret;
  cachedKey = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return cachedKey;
}

/** Returns the value once at least the floor has passed since `started`. Waiting costs no CPU time in a Worker. */
export async function atLeast<T>(started: number, value: T, floor = CODE_FLOOR_MS): Promise<T> {
  const wait = floor - (Date.now() - started);
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  return value;
}

/** A keyed hash, labelled by purpose: a budget can count requests, or a recovery code be checked, without storing the value. */
export async function keyedDigest(secret: string, domain: string, value: string): Promise<string> {
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(domain + ':' + value));
  return [...new Uint8Array(mac)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Claims one code request for this address, whoever asks and whether or not it has an account, so rotating
 * IP addresses can neither flood one inbox nor keep replacing someone's code. The claim is one atomic statement,
 * so simultaneous requests cannot all see an empty budget. Undefined means the budget is spent; otherwise the
 * caller releases the claim when the library refuses the request, so refusals cost nothing.
 */
export async function claimCode(db: D1Database, secret: string, email: string, budget: Budget = CODE_BUDGET): Promise<{ release(): Promise<void> } | undefined> {
  const key = await keyedDigest(secret, budget.domain, email.trim().toLowerCase());
  const claimed = await db.prepare(`INSERT INTO code_budget (key, started_at) SELECT ?1, unixepoch()
    WHERE (SELECT count(*) FROM code_budget WHERE key = ?1 AND started_at > unixepoch() - 3600) < ?2
      AND (SELECT count(*) FROM code_budget WHERE key = ?1 AND started_at > unixepoch() - 86400) < ?3
    RETURNING rowid`).bind(key, budget.hour, budget.day).first<{ rowid: number }>();
  if (!claimed) return undefined;
  return { release: async () => { await db.prepare('DELETE FROM code_budget WHERE rowid = ?').bind(claimed.rowid).run(); } };
}
