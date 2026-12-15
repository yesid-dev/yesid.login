/**
 * Codes from an authenticator app (RFC 6238): six digits, 30-second steps, HMAC-SHA1, which every app supports.
 * Pure WebCrypto. The caller stores the secret encrypted and remembers the last step it accepted, so a code works once.
 */
const PERIOD = 30;
const DIGITS = 6;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ISSUER = 'yesid.dev';

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / PERIOD);

/** A new 160-bit secret in base32, as authenticator apps expect it. */
export function newTotpSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function decodeBase32(text: string): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  let bits = 0, value = 0;
  for (const character of text.replace(/=+$/, '').toUpperCase()) {
    const index = BASE32.indexOf(character);
    if (index < 0) throw new Error('Invalid base32');
    value = (value << 5) | index; bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(bytes);
}

async function hotp(key: CryptoKey, counter: number): Promise<string> {
  const message = new ArrayBuffer(8);
  new DataView(message).setBigUint64(0, BigInt(counter));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, message));
  const offset = mac[mac.length - 1] & 15;
  const binary = ((mac[offset] & 127) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/** The code for a step; tests and enrollment previews use it. */
export async function totpAt(secret: string, step: number): Promise<string> {
  return hotp(await crypto.subtle.importKey('raw', decodeBase32(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']), step);
}

/**
 * The step a code belongs to, allowing one step of clock drift either side, and only if it is later than `after`.
 * Every candidate is computed and compared in full, so timing does not say which step matched.
 */
export async function matchStep(secret: string, code: string, after: number | null, now = Date.now()): Promise<number | undefined> {
  if (!/^\d{6}$/.test(code)) return undefined;
  const key = await crypto.subtle.importKey('raw', decodeBase32(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const step = currentStep(now);
  let matched: number | undefined;
  for (const candidate of [step - 1, step, step + 1]) {
    const expected = await hotp(key, candidate);
    let difference = 0;
    for (let index = 0; index < DIGITS; index += 1) difference |= expected.charCodeAt(index) ^ code.charCodeAt(index);
    if (difference === 0 && (after === null || candidate > after)) matched = candidate;
  }
  return matched;
}

/** What the QR code holds. The account label is the person's address, as apps show it under the issuer. */
export const otpauthUri = (secret: string, account: string) =>
  `otpauth://totp/${encodeURIComponent(ISSUER)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=${DIGITS}&period=${PERIOD}`;

const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** Ten one-time recovery codes such as `k7m2p-x9qrt`, from an alphabet with no look-alike characters. */
export function newRecoveryCodes(count = 10): string[] {
  const limit = 256 - (256 % RECOVERY_ALPHABET.length);
  return Array.from({ length: count }, () => {
    let raw = '';
    while (raw.length < 10) for (const byte of crypto.getRandomValues(new Uint8Array(16))) if (byte < limit && raw.length < 10) raw += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
    return raw.slice(0, 5) + '-' + raw.slice(5);
  });
}
/** Case, spaces and dashes are forgiven; anything else is not a recovery code. */
export function normalizeRecoveryCode(input: string): string | undefined {
  const raw = input.toLowerCase().replace(/[\s-]/g, '');
  return /^[a-hj-km-np-z2-9]{10}$/.test(raw) ? raw.slice(0, 5) + '-' + raw.slice(5) : undefined;
}
