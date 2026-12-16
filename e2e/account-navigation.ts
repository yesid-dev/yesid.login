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
  const dock = page.locator('.login-dock');
  const toggle = page.locator('button.login-fab-toggle');
  const link = page.getByRole('link', { name: label, exact: true });
  const theme = page.locator('button.login-theme');

  // Phone: one bottommost FAB expands an aligned column of circular FABs with labels beside them.
  await page.setViewportSize({ width: 390, height: 844 });
  await toggle.waitFor({ state: 'visible' });
  check(`${prefix}/390: dock starts collapsed to one FAB`, !await link.isVisible() && await toggle.isVisible());
  await toggle.click();
  await link.waitFor({ state: 'visible' });
  const mobileClear = await dock.evaluate(el => {
    const triggerBox = el.querySelector('button.login-fab-toggle')!.getBoundingClientRect();
    const triggerCenter = triggerBox.left + triggerBox.width / 2;
    const rows = [...el.querySelectorAll('.login-dock-items > *')].map(item => {
      const r = item.getBoundingClientRect();
      const icon = item.querySelector('.login-dock-icon')!.getBoundingClientRect();
      const text = item.querySelector('.login-dock-label')!.getBoundingClientRect();
      return { r, icon, text };
    });
    const inView = (r: DOMRect) => r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
    const stacked = rows.every((row, i) =>
      inView(row.r) &&
      row.icon.width === 44 && row.icon.height === 44 &&
      row.text.width > 20 && row.text.right < row.icon.left &&
      Math.abs((row.icon.left + row.icon.width / 2) - triggerCenter) <= 1 &&
      (i === rows.length - 1 ? row.r.bottom < triggerBox.top : row.r.bottom < rows[i + 1].r.top)
    );
    return { inViewTrigger: inView(triggerBox), count: rows.length, stacked };
  });
  check(`${prefix}/390: speed-dial FABs stack cleanly in one column with labels beside`, mobileClear.inViewTrigger && mobileClear.count >= 3 && mobileClear.stacked, JSON.stringify(mobileClear));
  await page.screenshot({ path: resolve(shots, `account-link-${prefix}-390.png`) });
  for (const hash of ['#/collections/pages/entries/area', '#/collections/pages/new', '#/collections/pages/entries/area/']) {
    await page.evaluate(value => { location.hash = value; }, hash);
    await dock.waitFor({ state: 'hidden' });
    check(`${prefix}/390: speed-dial hides and collapses on ${hash}`, !await toggle.isVisible() && await dock.getAttribute('data-open') === 'false');
  }
  await page.evaluate(() => { location.hash = '#/collections/pages'; });
  await toggle.waitFor({ state: 'visible' });

  // Desktop: left-rail dock shows all controls directly, with the mobile trigger hidden.
  await page.setViewportSize({ width: 1280, height: 844 });
  await link.waitFor({ state: 'visible' });
  await theme.waitFor({ state: 'visible' });
  const desktopClear = await dock.evaluate(el => {
    const items = [...el.querySelectorAll('.login-dock-items > *')].map(node => node.getBoundingClientRect());
    const triggerHidden = getComputedStyle(el.querySelector('button.login-fab-toggle')!).display === 'none';
    const inView = (r: DOMRect) => r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
    const disjoint = items.every((r, i) => inView(r) && (i === 0 || items[i - 1].bottom < r.top));
    return { triggerHidden, count: items.length, disjoint };
  });
  check(`${prefix}/1280: desktop rail controls are visible, tappable and non-overlapping`, desktopClear.triggerHidden && desktopClear.count >= 3 && desktopClear.disjoint, JSON.stringify(desktopClear));
  await page.screenshot({ path: resolve(shots, `account-link-${prefix}-1280.png`) });
  const before = await page.locator('html').getAttribute('data-theme');
  await theme.click();
  const after = await page.locator('html').getAttribute('data-theme');
  const persisted = await page.evaluate(() => ({
    theme: localStorage.getItem('theme'),
    prefs: JSON.parse(localStorage.getItem('sveltia-cms.prefs') || '{}').theme
  }));
  check(`${prefix}: Theme button switches theme and syncs both stores`, before !== after && persisted.theme === after && persisted.prefs === after, JSON.stringify({ before, after, persisted }));
  await theme.click();
  for (const hash of ['#/collections/pages/entries/area', '#/collections/pages/new', '#/collections/pages/entries/area/']) {
    await page.evaluate(value => { location.hash = value; }, hash);
    await link.waitFor({ state: 'hidden' });
    check(`${prefix}/1280: Account and Theme stay off ${hash}`, !await link.isVisible() && !await theme.isVisible());
  }
  await page.evaluate(() => { location.hash = '#/collections/pages'; });
  await link.waitFor({ state: 'visible' });
  await theme.waitFor({ state: 'visible' });
}
