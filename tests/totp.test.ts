import { expect, test } from 'bun:test';
import { currentStep, matchStep, newRecoveryCodes, newTotpSecret, normalizeRecoveryCode, otpauthUri, totpAt } from '../src/auth/internal/totp.ts';

// RFC 6238 appendix B, SHA-1 seed "12345678901234567890", truncated to six digits.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('codes match the RFC 6238 test vectors', async () => {
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [2000000000, '279037']] as const) {
    expect(await totpAt(RFC_SECRET, currentStep(seconds * 1000))).toBe(code);
  }
});

test('a code is accepted within one step of drift, once, and never for an earlier step', async () => {
  const now = 1_800_000_000_000, step = currentStep(now);
  expect(await matchStep(RFC_SECRET, await totpAt(RFC_SECRET, step), null, now)).toBe(step);
  expect(await matchStep(RFC_SECRET, await totpAt(RFC_SECRET, step - 1), null, now)).toBe(step - 1);
  expect(await matchStep(RFC_SECRET, await totpAt(RFC_SECRET, step + 1), null, now)).toBe(step + 1);
  expect(await matchStep(RFC_SECRET, await totpAt(RFC_SECRET, step - 2), null, now)).toBeUndefined();
  // Replay: the step already used, or an earlier one, is refused.
  expect(await matchStep(RFC_SECRET, await totpAt(RFC_SECRET, step), step, now)).toBeUndefined();
  expect(await matchStep(RFC_SECRET, await totpAt(RFC_SECRET, step - 1), step - 1, now)).toBeUndefined();
  expect(await matchStep(RFC_SECRET, '12345', null, now)).toBeUndefined();
  expect(await matchStep(RFC_SECRET, '12345a', null, now)).toBeUndefined();
});

test('new secrets are 160-bit base32 and the URI names yesid.dev', async () => {
  const secret = newTotpSecret();
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  expect(newTotpSecret()).not.toBe(secret);
  expect(otpauthUri(secret, 'me+tag@example.test')).toBe(`otpauth://totp/yesid.dev:me%2Btag%40example.test?secret=${secret}&issuer=yesid.dev&algorithm=SHA1&digits=6&period=30`);
});

test('recovery codes avoid look-alike characters and forgive case, spaces and dashes', () => {
  const codes = newRecoveryCodes();
  expect(codes).toHaveLength(10);
  expect(new Set(codes).size).toBe(10);
  for (const code of codes) {
    expect(code).toMatch(/^[a-hj-km-np-z2-9]{5}-[a-hj-km-np-z2-9]{5}$/);
    expect(normalizeRecoveryCode(code.toUpperCase().replace('-', ' '))).toBe(code);
  }
  expect(normalizeRecoveryCode('abcde-fghi1')).toBeUndefined();
  expect(normalizeRecoveryCode('123456')).toBeUndefined();
});
