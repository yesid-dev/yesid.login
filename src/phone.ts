const NANP_E164 = /^\+1[2-9]\d{2}[2-9]\d{6}$/;
const PHONE_MAX_LENGTH = 32;

/**
 * Normalizes a typed +1 North American number (forgiving spaces, dashes, dots, parentheses,
 * and a leading 1 or +1) to canonical E.164 `+1NXXNXXXXXX`, or returns undefined on invalid input.
 */
export function normalizePhone(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > PHONE_MAX_LENGTH) return undefined;
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return undefined;
  const digits = trimmed.replace(/\D/g, '');
  let national: string;
  if (trimmed.startsWith('+')) {
    if (digits.length !== 11 || !digits.startsWith('1')) return undefined;
    national = digits.slice(1);
  } else if (digits.length === 11 && digits.startsWith('1')) {
    national = digits.slice(1);
  } else if (digits.length === 10) {
    national = digits;
  } else {
    return undefined;
  }
  const e164 = `+1${national}`;
  return NANP_E164.test(e164) ? e164 : undefined;
}

/** Masks a canonical +1 E.164 number to its last two digits, e.g. `+1 ••• ••• ••23`. */
export const maskPhone = (e164: string): string => `+1 ••• ••• ••${e164.slice(-2)}`;
