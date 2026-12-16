import { resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { accountCopy, copy, peopleCopy, type Locale } from '../login/copy.ts';
import type { Check } from './checks.ts';

type Sql = (command: string) => Promise<string>;
type RequestCode = (page: Page, query: string, email: string) => Promise<void>;

// LOG-16 / Account access and A-1: real site-bound sessions, with no role bypass.
export async function accountNavigation(browser: Browser, sql: Sql, requestCode: RequestCode, code: string, origin: string, shots: string, check: Check) {
  const now = new Date().toISOString();
  for (const role of ['employee', 'it', 'owner']) {
    const canManage = role === 'owner' || role === 'it';
    const email = `e2e-account-${role}@example.test`;
    await sql(`INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('account-${role}','Account fixture','${email}',1,'${now}','${now}');
INSERT INTO membership(site_slug,user_id,role) VALUES ('example','account-${role}','${role}');`);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await requestCode(page, '?site=example&lang=en', email);
      await page.locator('#code').fill(code);
      await page.locator('form button[type="submit"]').click();
      await page.waitForURL(origin + '/example/');
      for (const lang of ['en', 'fr', 'es'] as const satisfies readonly Locale[]) {
        const common = copy[lang], accountText = accountCopy[lang], peopleText = peopleCopy[lang];
        const label = peopleText.account;
        await page.evaluate(value => localStorage.setItem('login.language', value), lang);
        await page.goto(origin + '/example/');
        const link = page.getByRole('link', { name: label, exact: true });
        await link.waitFor({ timeout: 15000 });
        await page.locator('#editor-start').waitFor({ state: 'detached' });
        check(`${role}/${lang}: Account link carries site and language`, await link.getAttribute('href') === `/account?site=example&lang=${lang}`);
        check(`${role}/${lang}: Switch link carries site and language`, await page.locator('a.login-switch').getAttribute('href') === `/?site=example&switch=1&lang=${lang}`);
        if (canManage) {
          check(`${role}/${lang}: People link carries language`, await page.locator('a.login-people').getAttribute('href') === `/example/people?lang=${lang}`);
        } else {
          check(`${role}/${lang}: employee has no People link in editor`, await page.locator('a.login-people').count() === 0);
        }
        await accountLinkLayout(page, label, `${role}-${lang}`, shots, check);
        // Every internal page connects cleanly to the others in the same tab, with role-gated People access.
        let openedPopup = false;
        const onPopup = () => { openedPopup = true; };
        page.on('popup', onPopup);
        try {
          await link.click();
          await page.waitForURL(`${origin}/account?site=example&lang=${lang}`);
          await page.locator('#email:enabled').waitFor();
          check(`${role}/${lang}: editor opens Account in the same tab (A-1)`, !openedPopup && page.url() === `${origin}/account?site=example&lang=${lang}` && await page.locator('html').getAttribute('lang') === lang);
          const accountPeople = page.getByRole('link', { name: peopleText.title, exact: true });
          check(`${role}/${lang}: Account shows People link only to managers`, await accountPeople.count() === (canManage ? 1 : 0));
          if (canManage) {
            await accountPeople.click();
            await page.waitForURL(`${origin}/example/people?lang=${lang}`);
            await page.locator('#email:enabled').waitFor();
            check(`${role}/${lang}: Account opens People in the same tab`, !openedPopup && page.url() === `${origin}/example/people?lang=${lang}`);
            await page.getByRole('link', { name: peopleText.account, exact: true }).click();
            await page.waitForURL(`${origin}/account?site=example&lang=${lang}`);
            await page.locator('#email:enabled').waitFor();
            check(`${role}/${lang}: People opens Account in the same tab`, !openedPopup && page.url() === `${origin}/account?site=example&lang=${lang}`);
          }
          await page.getByRole('link', { name: common.switchWebsites, exact: true }).click();
          await page.waitForURL(`${origin}/?site=example&switch=1&lang=${lang}`);
          await page.locator('.sites').waitFor();
          check(`${role}/${lang}: Account opens Switch websites in the same tab`, !openedPopup && page.url() === `${origin}/?site=example&switch=1&lang=${lang}`);
          const switchPeople = page.getByRole('link', { name: peopleText.title, exact: true });
          check(`${role}/${lang}: Switch websites shows Account and role-gated People links`,
            await page.getByRole('link', { name: peopleText.account, exact: true }).count() === 1 && await switchPeople.count() === (canManage ? 1 : 0));
          if (canManage) {
            await switchPeople.click();
            await page.waitForURL(`${origin}/example/people?lang=${lang}`);
            await page.locator('#email:enabled').waitFor();
            await page.getByRole('link', { name: common.switchWebsites, exact: true }).click();
            await page.waitForURL(`${origin}/?site=example&switch=1&lang=${lang}`);
            await page.locator('.sites').waitFor();
            check(`${role}/${lang}: Switch websites <-> People stays in the same tab`, !openedPopup);
          }
          await page.getByRole('link', { name: peopleText.account, exact: true }).click();
          await page.waitForURL(`${origin}/account?site=example&lang=${lang}`);
          await page.locator('#email:enabled').waitFor();
          await page.getByRole('link', { name: accountText.back, exact: true }).click();
          await page.waitForURL(`${origin}/example/**`);
          check(`${role}/${lang}: Switch -> Account -> editor stays in the same tab`, !openedPopup && new URL(page.url()).pathname === '/example/');
          if (lang === 'en') {
            await page.locator('a.login-switch').waitFor({ timeout: 15000 });
            await page.locator('a.login-switch').click();
            await page.waitForURL(`${origin}/?site=example&switch=1&lang=${lang}`);
            await page.locator('.sites').waitFor();
            await page.getByRole('button', { name: common.keepEditing, exact: true }).click();
            await page.waitForURL(`${origin}/example/**`);
            check(`${role}/${lang}: editor <-> Switch websites stays in the same tab`, !openedPopup && new URL(page.url()).pathname === '/example/');
            if (canManage) {
              await page.locator('a.login-people').waitFor({ timeout: 15000 });
              await page.locator('a.login-people').click();
              await page.waitForURL(`${origin}/example/people?lang=${lang}`);
              await page.locator('#email:enabled').waitFor();
              await page.getByRole('link', { name: peopleText.back, exact: true }).click();
              await page.waitForURL(`${origin}/example/**`);
              check(`${role}/${lang}: editor <-> People stays in the same tab`, !openedPopup && new URL(page.url()).pathname === '/example/');
            }
          }
        } finally { page.off('popup', onPopup); }
      }
    } finally {
      await context.close();
      // Always remove the synthetic fixture, so a failed check cannot block the next run.
      await sql(`DELETE FROM membership WHERE user_id='account-${role}'; DELETE FROM user WHERE id='account-${role}';`);
    }
  }
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(origin + '/example/');
    await page.waitForURL(origin + '/?site=example');
    check('signed-out visitor has no My account link', await page.getByRole('link', { name: /My account|Mon compte|Mi cuenta/ }).count() === 0);
  } finally { await context.close(); }
}

async function accountLinkLayout(page: Page, label: string, prefix: string, shots: string, check: Check) {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const link = page.getByRole('link', { name: label, exact: true });
    const clear = await link.evaluate(account => {
      const a = account.getBoundingClientRect();
      return { box: a.toJSON(), clear: a.width >= 44 && a.height >= 44 && a.left >= 0 && a.right <= innerWidth && a.top >= 0 && a.bottom <= innerHeight &&
        [...document.querySelectorAll('a.login-people, a.login-switch')].every(other => {
          const b = other.getBoundingClientRect();
          return a.bottom <= b.top || a.top >= b.bottom || a.right <= b.left || a.left >= b.right;
        }) };
    });
    check(`${prefix}/${width}: Account is visible, tappable and clear of other links`, clear.clear, JSON.stringify(clear));
    await page.screenshot({ path: resolve(shots, `account-link-${prefix}-${width}.png`) });
    for (const hash of ['#/collections/pages/entries/area', '#/collections/pages/new', '#/collections/pages/entries/area/']) {
      await page.evaluate(value => { location.hash = value; }, hash);
      await link.waitFor({ state: 'hidden' });
      check(`${prefix}/${width}: Account stays off ${hash}`, !await link.isVisible());
    }
    await page.evaluate(() => { location.hash = '#/collections/pages'; });
    await link.waitFor();
  }
}
