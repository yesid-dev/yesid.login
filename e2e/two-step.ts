import { resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import type { Check } from './checks.ts';
import { accountCopy, copy } from '../login/copy.ts';
import { currentStep, totpAt } from '../src/auth/internal/totp.ts';

type Sql = (command: string) => Promise<string>;
type RequestCode = (page: Page, query: string, email: string) => Promise<void>;
type SetPendingCode = (email: string, code?: string, type?: string) => Promise<void>;

const EMAIL = 'e2e-two-step@example.test';
const PASSWORD = 'a sound long passphrase for e2e';

/**
 * W-1, W-3 and T-1 to T-3 in a real browser: turn on two-step verification from Account with the page's own QR key,
 * add a password, then sign in with the password and an app code. The outbound breach check is blocked in E2E, so
 * this also proves an unreachable screening service lets the person through.
 */
export async function twoStepJourney(browser: Browser, sql: Sql, requestCode: RequestCode, setPendingCode: SetPendingCode, code: string, origin: string, shots: string, check: Check) {
  const now = new Date().toISOString();
  await sql(`INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('two-step-owner','Two-step fixture','${EMAIL}',1,'${now}','${now}');
INSERT INTO membership(site_slug,user_id,role) VALUES ('example','two-step-owner','owner');`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await requestCode(page, '?site=example&lang=en', EMAIL);
    await page.locator('#code').fill(code);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(origin + '/example/');

    const text = accountCopy.en;
    await page.goto(origin + '/account?site=example&lang=en');
    await page.getByRole('button', { name: text.twoStepTurnOn, exact: true }).click();
    await page.getByRole('button', { name: text.confirmSend, exact: true }).click();
    await page.locator('#security-code').waitFor();
    await setPendingCode(EMAIL, code, 'email-verification');
    await page.locator('#security-code').fill(code);
    await page.getByRole('button', { name: text.confirmAction, exact: true }).click();
    await page.locator('.totp-qr').waitFor();
    const secret = (await page.locator('.totp-secret code').innerText()).replace(/\s/g, '');
    check('W-1: the page draws the QR code itself and shows the key', /^[A-Z2-7]{32}$/.test(secret) && await page.locator('.totp-qr path').count() === 1);
    await page.screenshot({ path: resolve(shots, 'two-step-setup-1280.png'), fullPage: true });
    await page.locator('#setup-code').fill(await totpAt(secret, currentStep()));
    await page.getByRole('button', { name: text.confirmAction, exact: true }).click();
    await page.getByRole('heading', { name: text.recoveryTitle, exact: true }).waitFor();
    const recovery = await page.locator('.recovery-codes li').allInnerTexts();
    check('W-1: ten recovery codes shown once', recovery.length === 10 && recovery.every(value => /^[a-z2-9]{5}-[a-z2-9]{5}$/.test(value)));
    await page.getByRole('button', { name: text.recoverySaved, exact: true }).click();
    check('W-1: the codes go once saved', await page.locator('.recovery-codes').count() === 0);

    await page.getByRole('button', { name: text.passwordAdd, exact: true }).click();
    await page.locator('#new-password').fill(PASSWORD);
    await page.getByRole('button', { name: text.passwordSave, exact: true }).click();
    await page.getByText(text.passwordSaved, { exact: true }).waitFor();
    check('W-3: a password saves inside the confirmation window', await page.getByText(text.passwordIsSet, { exact: true }).isVisible());

    await page.evaluate(() => localStorage.clear());
    await page.goto(origin + '/?lang=en'); await page.locator('#email').waitFor();
    check('T-1: the password stays behind the other ways to sign in', !await page.getByRole('button', { name: copy.en.usePassword, exact: true }).isVisible());
    await page.getByRole('button', { name: copy.en.otherWays, exact: true }).click();
    await page.getByRole('button', { name: copy.en.usePassword, exact: true }).click();
    await page.locator('#email').fill(EMAIL);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('form button[type="submit"]').click();
    await page.getByRole('heading', { name: copy.en.secondTitle, exact: true }).waitFor();
    check('T-2: the password sign-in asks for the app code and stores no session', await page.evaluate(() =>
      Object.keys(localStorage).every(key => !key.startsWith('login.session.')) && sessionStorage.getItem('login.pending') === null));
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.screenshot({ path: resolve(shots, `two-step-second-${width}.png`) });
    }
    await page.locator('#second-code').fill('000000');
    await page.locator('form button[type="submit"]').click();
    await page.locator('#second-error').filter({ hasText: copy.en.secondInvalid }).waitFor();
    await page.locator('#second-code').fill(await totpAt(secret, currentStep() + 1));
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(origin + '/example/', { timeout: 15000 });
    check('T-3: the app code finishes the sign-in and opens the only Site', typeof await page.evaluate(() => JSON.parse(localStorage.getItem('login.session.example') || 'null')?.token) === 'string');
  } finally {
    await context.close();
    await sql("DELETE FROM session WHERE userId='two-step-owner'; DELETE FROM membership WHERE user_id='two-step-owner'; DELETE FROM user WHERE id='two-step-owner';");
  }
}
