const NANP_E164 = /^\+1[2-9]\d{2}[2-9]\d{6}$/;
const PHONE_MAX_LENGTH = 32;

/**
 * Blocked `+1` NANP area codes (anti-pumping guard, aligned with Pauso):
 * toll-free, premium (`900`/`976`), non-geographic/satellite/special codes,
 * and Caribbean/Atlantic/Pacific NANP territories outside Canada and the US states.
 */
const BLOCKED_AREA_CODES: ReadonlySet<string> = new Set([
  // Toll-free and premium.
  '800', '822', '833', '844', '855', '866', '877', '880', '881', '882', '883', '884', '885', '886', '887', '888', '889',
  '900', '976',
  // Non-geographic, PCS/M2M, Canadian satellite (600-series), and special/reserved NANP codes.
  '456', '500', '521', '522', '523', '524', '525', '526', '527', '528', '529',
  '532', '533', '544', '555', '566', '577', '588', '600', '622', '633', '644', '655', '677', '688', '700', '710', '950',
  // NANP members and territories outside Canada and the US states.
  '242', '246', '264', '268', '284', '340', '345', '441', '473', '649', '658', '664', '670', '671', '684',
  '721', '758', '767', '784', '787', '809', '829', '849', '868', '869', '876', '939'
]);

const isServiceCode = (code: string): boolean => code[1] === '1' && code[2] === '1';

/** True when `e164` is an allowed CA/US `+1` destination for outbound SMS codes. */
export function isAllowedPhone(e164: string): boolean {
  if (!NANP_E164.test(e164)) return false;
  const area = e164.slice(2, 5);
  const exchange = e164.slice(5, 8);
  return !BLOCKED_AREA_CODES.has(area) && exchange !== '976' && !isServiceCode(area) && !isServiceCode(exchange);
}

/**
 * Normalizes a typed +1 North American number (forgiving spaces, dashes, dots, parentheses,
 * and a leading 1 or +1) to canonical E.164 `+1NXXNXXXXXX`, or returns undefined on invalid or blocked input.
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
  return isAllowedPhone(e164) ? e164 : undefined;
}

/** Masks a canonical +1 E.164 number to its last two digits, e.g. `+1 ••• ••• ••23`. */
export const maskPhone = (e164: string): string => `+1 ••• ••• ••${e164.slice(-2)}`;
