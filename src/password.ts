/**
 * The optional password: PBKDF2-SHA256 with a 16-byte salt at 100 000 iterations, the most workerd allows (it refuses
 * more), with a constant-time comparison. Breach screening asks Have I Been Pwned by k-anonymity: only the first five
 * characters of the password's SHA-1 leave the Worker, with padding, and nothing about it is logged.
 */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;
const ITERATIONS = 100_000;
const SCHEME = 'pbkdf2-sha256';

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
function fromBase64(value: string): Uint8Array<ArrayBuffer> | undefined {
  try { return Uint8Array.from(atob(value), character => character.charCodeAt(0)); } catch { return undefined; }
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

/** `pbkdf2-sha256$100000$<salt>$<digest>`, in base64. */
export async function hashPassword(password: string): Promise<string> {
  if (!password || password.length > PASSWORD_MAX) throw new RangeError('Password length out of bounds');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${SCHEME}$${ITERATIONS}$${toBase64(salt)}$${toBase64(await derive(password, salt, ITERATIONS))}`;
}

/** A malformed or foreign hash never verifies. */
export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  if (!password || password.length > PASSWORD_MAX) return false;
  const [scheme, rounds, saltText, digestText, ...rest] = hash.split('$');
  const iterations = Number(rounds), salt = fromBase64(saltText ?? ''), expected = fromBase64(digestText ?? '');
  // Only the exact scheme this service writes verifies: a weakened or truncated row never does.
  if (scheme !== SCHEME || rest.length || iterations !== ITERATIONS || salt?.length !== 16 || expected?.length !== 32) return false;
  const actual = await derive(password, salt, iterations);
  let difference = 0;
  for (let index = 0; index < 32; index += 1) difference |= actual[index] ^ expected[index];
  return difference === 0;
}

export type BreachCheck = 'breached' | 'clear' | 'unavailable';

/** An unavailable service never blocks the person: the password is optional, and its length rule still holds. */
export async function passwordBreached(password: string, fetcher: typeof fetch = fetch): Promise<BreachCheck> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(password.normalize('NFKC'))));
  const hex = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
  try {
    const response = await fetcher('https://api.pwnedpasswords.com/range/' + hex.slice(0, 5), {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'yesid-login-password-check' }, signal: AbortSignal.timeout(2500)
    });
    if (!response.ok) return 'unavailable';
    for (const line of (await response.text()).split(/\r?\n/)) {
      const [suffix, count] = line.trim().split(':');
      if (suffix?.toUpperCase() === hex.slice(5)) return Number(count) > 0 ? 'breached' : 'clear';
    }
    return 'clear';
  } catch { return 'unavailable'; }
}
