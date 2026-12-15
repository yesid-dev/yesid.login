import { resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import type { Check } from './checks.ts';
import { accountCopy, copy } from '../login/copy.ts';

type Sql = (command: string) => Promise<string>;
type RequestCode = (page: Page, query: string, email: string) => Promise<void>;
type SetPendingCode = (email: string, code?: string, type?: string) => Promise<void>;

const EMAIL = 'e2e-passkey@example.test';

/**
 * P-1 to P-4 in a real browser with Chromium's virtual authenticator: confirm by code, add a passkey on Account, then
 * sign in with it alone. The fixture person is separate, so no other journey depends on this one.
 */
export async function passkeyJourney(browser: Browser, sql: Sql, requestCode: RequestCode, setPendingCode: SetPendingCode, code: string, origin: string, shots: string, check: Check) {
  const now = new Date().toISOString();
  await sql(`INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('passkey-owner','Passkey fixture','${EMAIL}',1,'${now}','${now}');
INSERT INTO membership(site_slug,user_id,role) VALUES ('example','passkey-owner','owner');`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true
    } });

    await requestCode(page, '?site=example&lang=en', EMAIL);
    await page.locator('#code').fill(code);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(origin + '/example/');

    const text = accountCopy.en;
    await page.goto(origin + '/account?site=example&lang=en');
    // The section heading is on the page from the start; its list fills in once the session is restored.
    await page.getByRole('heading', { name: text.passkeys, exact: true }).waitFor();
    await page.getByText(text.passkeysNone, { exact: true }).waitFor();
    check('P-2: Account lists no passkey yet', await page.locator('.passkey-list li').count() === 0);
    // W-3: saving a password outside a Confirmation asks for one inside the Password card and locks the form meanwhile.
    const passwordCard = page.locator('section[aria-labelledby="password-heading"]');
    await page.getByRole('button', { name: text.passwordAdd, exact: true }).click();
    await page.locator('#new-password').fill('a long and sound passphrase');
    await page.getByRole('button', { name: text.passwordSave, exact: true }).click();
    await passwordCard.getByRole('heading', { name: text.confirmTitle, exact: true }).waitFor();
    check('W-3: the Confirmation opens in the Password card with the form locked', await page.locator('#new-password').isDisabled()
      && await page.getByRole('button', { name: text.confirmSend, exact: true }).evaluate(el => el === document.activeElement));
    await passwordCard.locator('.confirm-step').getByRole('button', { name: text.confirmCancel, exact: true }).click();
    check('W-3: cancelling the Confirmation unlocks the password form', await page.locator('.confirm-step').count() === 0 && await page.locator('#new-password').isEnabled());
    await passwordCard.getByRole('button', { name: text.confirmCancel, exact: true }).click();
    await page.getByRole('button', { name: text.passkeyAdd, exact: true }).click();
    await page.getByRole('heading', { name: text.confirmTitle, exact: true }).waitFor();
    check('P-2: adding a passkey asks to confirm by email first', (await page.locator('.confirm-step').innerText()).includes(EMAIL));
    await page.getByRole('button', { name: text.confirmSend, exact: true }).click();
    await page.locator('#security-code').waitFor();
    check('P-4: the security code notice appears in the Passkeys card', await page.locator('section[aria-labelledby="passkeys-heading"] [role="status"]').filter({ hasText: EMAIL }).count() === 1);
    await setPendingCode(EMAIL, code, 'email-verification');
    await page.locator('#security-code').fill(code);
    await page.getByRole('button', { name: text.confirmAction, exact: true }).click();
    await page.getByText(text.passkeyAdded, { exact: true }).waitFor({ timeout: 15000 });
    const stored = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    check('P-2: one discoverable passkey bound to this host', stored.credentials.length === 1 && stored.credentials[0].isResidentCredential && stored.credentials[0].rpId === 'localhost');
    check('P-3: Account lists the new passkey', await page.locator('.passkey-list li').count() === 1);
    await page.screenshot({ path: resolve(shots, 'passkeys-account-1280.png'), fullPage: true });

    // Signed out: the stored token goes, so only the passkey can sign back in.
    await page.evaluate(() => localStorage.clear());
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(origin + '/?lang=en');
      const choice = page.getByRole('button', { name: copy.en.passkey, exact: true });
      await choice.waitFor();
      const box = await choice.boundingBox();
      check(`P-1: passkey choice is tappable at ${width}px`, !!box && box.height >= 44 && box.x >= 0 && box.x + box.width <= width);
      await page.screenshot({ path: resolve(shots, `passkeys-sign-in-${width}.png`) });
    }
    await page.getByRole('button', { name: copy.en.passkey, exact: true }).click();
    await page.waitForURL(origin + '/example/', { timeout: 15000 });
    const token = await page.evaluate(() => JSON.parse(localStorage.getItem('login.session.example') || 'null')?.token);
    check('P-1: a passkey alone signs in and opens the only Site', typeof token === 'string' && token.includes('.'));

    // P-4: once the person has no Site left, the same passkey no longer signs in, and the reply stays neutral.
    await sql("DELETE FROM session WHERE userId='passkey-owner'; DELETE FROM membership WHERE user_id='passkey-owner';");
    await page.evaluate(() => localStorage.clear());
    await page.goto(origin + '/?lang=en');
    await page.getByRole('button', { name: copy.en.passkey, exact: true }).click();
    await page.getByText(copy.en.passkeyRefused, { exact: true }).waitFor();
    check('P-4: a passkey without a Site gets the neutral refusal', page.url().startsWith(origin + '/?lang=en'));
  } finally {
    await context.close();
    await sql("DELETE FROM session WHERE userId='passkey-owner'; DELETE FROM membership WHERE user_id='passkey-owner'; DELETE FROM user WHERE id='passkey-owner';");
  }
}
