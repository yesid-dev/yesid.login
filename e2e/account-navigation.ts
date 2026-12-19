import { resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { accountCopy, copy, peopleCopy, siteSettingsCopy, type Locale } from '../login/copy.ts';
import { connectionsCopy } from '../login/oauth/copy.ts';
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
        const common = copy[lang], accountText = accountCopy[lang], peopleText = peopleCopy[lang], settingsText = siteSettingsCopy[lang];
        const label = peopleText.account;
        await page.evaluate(value => localStorage.setItem('login.language', value), lang);
        await page.goto(origin + '/example/');
        const link = page.getByRole('link', { name: label, exact: true });
        await link.waitFor({ timeout: 15000 });
        await page.locator('#editor-start').waitFor({ state: 'detached' });
        const brandHeading = page.locator('img.logo ~ h1');
        if (await brandHeading.count()) {
          await page.waitForFunction(() => document.querySelector('img.logo ~ h1')?.textContent?.includes('yesid.dev'));
          const entranceBrand = await page.evaluate(() => ({
            logo: document.querySelector('img.logo')?.getAttribute('src'),
            heading: document.querySelector('img.logo ~ h1')?.textContent?.trim(),
            title: document.title
          }));
          check(`${role}/${lang}: editor error screen uses yesid.dev branding instead of Sveltia CMS`,
            !!entranceBrand.logo?.startsWith('/login/favicon-')
            && entranceBrand.heading === 'Example | yesid.dev'
            && !entranceBrand.title.includes('Sveltia CMS')
            && entranceBrand.title.includes('yesid.dev'),
            JSON.stringify(entranceBrand));
        }
        check(`${role}/${lang}: Account link carries site and language`, await link.getAttribute('href') === `/account?site=example&lang=${lang}`);
        check(`${role}/${lang}: Site settings link carries language for every role`, await page.locator('a.login-settings').getAttribute('href') === `/example/settings?lang=${lang}`);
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
          const accountSettings = page.getByRole('link', { name: settingsText.title, exact: true });
          check(`${role}/${lang}: Account shows Site settings to every role, People only to managers, and no Connected AI apps`,
            await accountSettings.count() === 1 && await accountPeople.count() === (canManage ? 1 : 0) && await page.getByRole('heading', { name: connectionsCopy[lang].heading, exact: true }).count() === 0);
          await accountSettings.click();
          await page.waitForURL(`${origin}/example/settings?lang=${lang}`);
          await page.getByRole('heading', { name: connectionsCopy[lang].heading, exact: true }).waitFor();
          check(`${role}/${lang}: Account opens Site settings in the same tab`, !openedPopup && page.url() === `${origin}/example/settings?lang=${lang}`);
          if (canManage) {
            await page.getByRole('link', { name: peopleText.title, exact: true }).click();
            await page.waitForURL(`${origin}/example/people?lang=${lang}`);
            await page.locator('#email:enabled').waitFor();
            await page.getByRole('link', { name: settingsText.title, exact: true }).click();
            await page.waitForURL(`${origin}/example/settings?lang=${lang}`);
            await page.getByRole('heading', { name: connectionsCopy[lang].heading, exact: true }).waitFor();
            check(`${role}/${lang}: Site settings <-> People stays in the same tab`, !openedPopup);
          } else {
            check(`${role}/${lang}: Site settings hides People link for employee`, await page.getByRole('link', { name: peopleText.title, exact: true }).count() === 0);
          }
          await page.getByRole('link', { name: peopleText.account, exact: true }).click();
          await page.waitForURL(`${origin}/account?site=example&lang=${lang}`);
          await page.locator('#email:enabled').waitFor();
          check(`${role}/${lang}: Site settings opens Account in the same tab`, !openedPopup && page.url() === `${origin}/account?site=example&lang=${lang}`);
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
          check(`${role}/${lang}: Switch websites shows Account, Site settings and role-gated People links`,
            await page.getByRole('link', { name: peopleText.account, exact: true }).count() === 1
            && await page.getByRole('link', { name: settingsText.title, exact: true }).count() === 1
            && await switchPeople.count() === (canManage ? 1 : 0));
          await page.getByRole('link', { name: settingsText.title, exact: true }).click();
          await page.waitForURL(`${origin}/example/settings?lang=${lang}`);
          await page.getByRole('heading', { name: connectionsCopy[lang].heading, exact: true }).waitFor();
          await page.getByRole('link', { name: common.switchWebsites, exact: true }).click();
          await page.waitForURL(`${origin}/?site=example&switch=1&lang=${lang}`);
          await page.locator('.sites').waitFor();
          check(`${role}/${lang}: Switch websites <-> Site settings stays in the same tab`, !openedPopup);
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
            await page.locator('a.login-settings').waitFor({ timeout: 15000 });
            await page.locator('a.login-settings').click();
            await page.waitForURL(`${origin}/example/settings?lang=${lang}`);
            await page.getByRole('heading', { name: connectionsCopy[lang].heading, exact: true }).waitFor();
            await page.getByRole('link', { name: peopleText.back, exact: true }).click();
            await page.waitForURL(`${origin}/example/**`);
            check(`${role}/${lang}: editor <-> Site settings stays in the same tab`, !openedPopup && new URL(page.url()).pathname === '/example/');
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
  const standalone = await browser.newContext();
  try {
    const email = 'e2e-account-standalone@example.test';
    await sql(`INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('account-standalone','Standalone fixture','${email}',1,'${now}','${now}');
INSERT INTO membership(site_slug,user_id,role) VALUES ('example','account-standalone','owner');`);
    const page = await standalone.newPage();
    await page.goto(origin + '/account?lang=en');
    await page.waitForURL(origin + '/?account=1&lang=en');
    await requestCode(page, '?account=1&lang=en', email);
    await page.locator('#code').fill(code);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(`${origin}/account?lang=en`);
    await page.locator('#email:enabled').waitFor();
    check('standalone /account works without ?site=, lists websites with direct Site settings and People links, and hides Connected AI apps',
      await page.getByRole('heading', { name: accountCopy.en.sitesHeading, exact: true }).isVisible()
      && await page.getByRole('link', { name: `Example · ${copy.en.openEditor}`, exact: true }).getAttribute('href') === '/example/'
      && await page.getByRole('link', { name: `${siteSettingsCopy.en.title} · Example`, exact: true }).getAttribute('href') === '/example/settings?lang=en'
      && await page.getByRole('link', { name: `${peopleCopy.en.title} · Example`, exact: true }).getAttribute('href') === '/example/people?lang=en'
      && await page.getByRole('heading', { name: connectionsCopy.en.heading, exact: true }).count() === 0);
    await page.screenshot({ path: resolve(shots, 'account-standalone-1280.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: resolve(shots, 'account-standalone-390.png'), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.getByRole('link', { name: `${siteSettingsCopy.en.title} · Example`, exact: true }).click();
    await page.waitForURL(`${origin}/?site=example&to=settings&lang=en`);
    await requestCode(page, '?site=example&to=settings&lang=en', email);
    await page.locator('#code').fill(code);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(`${origin}/example/settings?lang=en`);
    await page.getByRole('heading', { name: connectionsCopy.en.heading, exact: true }).waitFor();
    check('standalone /account -> Site settings deep-links cleanly back to /example/settings?lang=en after site sign-in', page.url() === `${origin}/example/settings?lang=en`);
    await page.goto(origin + '/account?lang=en');
    await page.locator('#email:enabled').waitFor();
    await page.getByRole('button', { name: copy.en.signOut, exact: true }).click();
    await page.waitForURL(origin + '/?lang=en');
    await page.locator('#email').waitFor();
    check('standalone /account sign-out clears login.session.account', await page.evaluate(() => localStorage.getItem('login.session.account')) === null);
  } finally {
    await standalone.close();
    await sql("DELETE FROM session WHERE userId='account-standalone'; DELETE FROM membership WHERE user_id='account-standalone'; DELETE FROM user WHERE id='account-standalone';");
  }
  const multi = await browser.newContext();
  try {
    const email = 'e2e-account-multi@example.test';
    await sql(`INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('account-multi','Multi fixture','${email}',1,'${now}','${now}');
INSERT INTO membership(site_slug,user_id,role) VALUES ('example','account-multi','owner');
INSERT INTO membership(site_slug,user_id,role) VALUES ('choice','account-multi','employee');`);
    const page = await multi.newPage();
    await requestCode(page, '?lang=en', email);
    await page.locator('#code').fill(code);
    await page.locator('form button[type="submit"]').click();
    await page.locator('.sites').waitFor();
    check('multi-site chooser exposes Open editor, Site settings, role-gated People per site, and My account',
      await page.getByRole('button', { name: copy.en.openEditor, exact: true }).count() === 2
      && await page.getByRole('button', { name: `${siteSettingsCopy.en.title} · Example`, exact: true }).count() === 1
      && await page.getByRole('button', { name: `${peopleCopy.en.title} · Example`, exact: true }).count() === 1
      && await page.getByRole('button', { name: `${siteSettingsCopy.en.title} · Choice`, exact: true }).count() === 1
      && await page.getByRole('button', { name: `${peopleCopy.en.title} · Choice`, exact: true }).count() === 0
      && await page.getByRole('button', { name: peopleCopy.en.account, exact: true }).count() === 1);
    await page.screenshot({ path: resolve(shots, 'multi-site-chooser-1280.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: resolve(shots, 'multi-site-chooser-390.png'), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.getByRole('button', { name: `${siteSettingsCopy.en.title} · Choice`, exact: true }).click();
    await page.waitForURL(`${origin}/choice/settings?lang=en`);
    await page.getByRole('heading', { name: connectionsCopy.en.heading, exact: true }).waitFor();
    check('multi-site chooser Site settings binds the chosen site and opens /choice/settings directly', page.url() === `${origin}/choice/settings?lang=en`);
    // Fresh (non-resumed) Switch websites also exposes My account, Site settings and People and binds on click.
    await page.evaluate(() => localStorage.clear());
    await requestCode(page, '?site=example&switch=1&lang=en', email);
    await page.locator('#code').fill(code);
    await page.locator('form button[type="submit"]').click();
    await page.locator('.switch-links').waitFor();
    check('fresh Switch websites exposes My account, Site settings and role-gated People',
      await page.getByRole('button', { name: peopleCopy.en.account, exact: true }).count() === 1
      && await page.getByRole('button', { name: siteSettingsCopy.en.title, exact: true }).count() === 1
      && await page.getByRole('button', { name: peopleCopy.en.title, exact: true }).count() === 1);
    await page.screenshot({ path: resolve(shots, 'switch-sites-1280.png'), fullPage: true });
    await page.getByRole('button', { name: siteSettingsCopy.en.title, exact: true }).click();
    await page.waitForURL(`${origin}/example/settings?lang=en`);
    await page.getByRole('heading', { name: connectionsCopy.en.heading, exact: true }).waitFor();
    check('fresh Switch websites Site settings binds and opens /example/settings directly', page.url() === `${origin}/example/settings?lang=en`);
  } finally {
    await multi.close();
    await sql("DELETE FROM session WHERE userId='account-multi'; DELETE FROM membership WHERE user_id='account-multi'; DELETE FROM user WHERE id='account-multi';");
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
