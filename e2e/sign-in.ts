import { brandLayouts } from './brand-layouts.ts';
import {
  cancelledTransition, checkContrast, log10Chrome, log10Focus, log10Motion, log10Preferences,
  log11Acceptance, log11Chrome, log11Error, log11Links, watchMotion
} from './checks.ts';
import { SCENARIO_NAMES, SHARDS, assertShardAssignment, parseShard, type ScenarioName } from './shards.ts';
import { sitesHandoff, editorLoading } from './sites-handoff.ts';
import { accountNavigation } from './account-navigation.ts';
import { passkeyJourney } from './passkeys.ts';
import { twoStepJourney } from './two-step.ts';
import { mcpConsentJourney } from './mcp-consent.ts';
import { privacy, terms, LEGAL_UPDATED } from '../login/legal/copy.ts';
import { accountCopy, copy, peopleCopy, throttleMessage, type Locale } from '../login/copy.ts';
import { legalDate } from '../login/legal/render.ts';
import { exampleSiteSql } from '../scripts/example-fixture.ts';
// A real sign-in in a real browser, against the real Worker and a local database: type a code, press the button, land in the editor.
// Unit tests can't catch a page that refuses a valid code, so run this before deploying any login change: `bun run test:e2e`.
// Email isn't sent locally, so the script gives the pending code a known value in the local database, the way the Worker stores it.
import { passcodeEmail, welcomeEmail, ownerNoticeEmail, emailChangedEmail } from '../src/mail/index.ts';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, Locator, Page } from 'playwright-core';
import { closeResourceSet, startLocalBrowser, startLocalWorker } from './runtime.ts';
import { cleanup, cleanupStarted, closeWorkerProcesses, warmProcessInventory, withDeadline } from './process-ownership.ts';

assertShardAssignment(SCENARIO_NAMES, SHARDS);

process.env.WRANGLER_SEND_METRICS = 'false';
const PORT = Number(process.env.LOGIN_E2E_PORT || 8799);
const ORIGIN = `http://localhost:${PORT}`;
const shard = parseShard(process.env.LOGIN_E2E_SHARD || '1/4', SHARDS.length);
const STATE = `.wrangler/e2e/shard-${shard}`;
const SHOTS = process.env.LOGIN_E2E_SHOTS || resolve(STATE, 'shots');
const OWNER = 'e2e-owner@example.test';
const CODE = '482915';
const TAP_MIN = 44;

/** Each fixture command gets a minute, and the whole run ten. */
const COMMAND_LIMIT_MS = 60_000;
const RUN_LIMIT_MS = 10 * 60_000;
let lastPassed = 'nothing yet';
const started = performance.now();
let commandMs = 0, commandCount = 0;
async function timed<T>(name: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try { return await work(); } finally { console.info(`timing - ${name}: ${Math.round(performance.now() - start)} ms`); }
}
let worker: Awaited<ReturnType<typeof startLocalWorker>> | undefined;
let workerStart: ReturnType<typeof startLocalWorker> | undefined;
async function fixtureCommand<T>(work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  commandCount += 1;
  try {
    return await withDeadline(work, COMMAND_LIMIT_MS, 'Fixture command exceeded COMMAND_LIMIT_MS', false);
  } finally { commandMs += performance.now() - start; }
}
async function sql(command: string): Promise<string> {
  if (!worker) throw new Error('Local Worker is not running');
  const local = worker;
  return fixtureCommand(() => local.sql(command));
}

/** Replaces the code the Worker just generated with a known one, stored exactly as Better Auth stores it. */
async function setPendingCode(email: string, code = CODE, type = 'sign-in') {
  const hash = createHash('sha256').update(code).digest('base64url');
  await sql(`UPDATE verification SET value = '${hash}:0' WHERE identifier = '${type}-otp-${email}'`);
}

async function prepare() {
  rmSync(STATE, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
  worker = await (workerStart = startLocalWorker(PORT, COMMAND_LIMIT_MS));
  const local = worker;
  await fixtureCommand(() => local.migrate());
  const now = new Date().toISOString();
  await sql(`${exampleSiteSql}
INSERT INTO site(slug,owner,repo,branch,label,installation_id) VALUES ('choice','fixture','fixture','main','Choice','fake');
INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('e2e-owner','E2E','${OWNER}',1,'${now}','${now}');
    INSERT INTO membership (site_slug,user_id,role) VALUES ('example','e2e-owner','owner');`);
}

function check(name: string, passed: boolean, detail = '') {
  if (!passed) throw new Error(`FAILED: ${name}${detail ? ` (${detail})` : ''}`);
  console.info(`ok - ${name}`);
  lastPassed = name;
}

const codeField = (page: Page) => page.locator('#code');

async function requestCode(page: Page, query: string, email = OWNER) {
  await sql('DELETE FROM rateLimit');
  await page.goto(`${ORIGIN}/${query}`);
  await page.locator('#email').fill(email);
  await page.locator('form button[type="submit"]').click();
  await codeField(page).waitFor();
  await setPendingCode(email);
}

// LOG-3 / S-17: switching remains a server sign-out; translated actions must fit.
async function switchActionsFit(page: Page) {
  const viewport = page.viewportSize()!;
  for (const lang of ['fr', 'en', 'es']) for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [screen, path, ready] of [
      ['switch', '/?site=example&switch=1&', '.sites'],
      ['people', '/example/people?', '#email:enabled']
    ]) {
      await page.goto(`${ORIGIN}${path}lang=${lang}`);
      await page.locator(ready).waitFor();
      await page.evaluate(() => document.fonts.ready);
      const clipped = await page.locator('main button, main a[data-slot="button"]').evaluateAll(buttons => buttons.flatMap(button => {
        const box = button.getBoundingClientRect();
        if (box.left < 0 || box.right > document.documentElement.clientWidth) return [button.textContent?.trim()];
        const container = button.closest('[data-slot="card"]')
          ?? button.closest('.people-add')?.querySelector('[data-slot="card"]');
        if (!container) return [`Missing container: ${button.textContent?.trim()}`];
        const bounds = container.getBoundingClientRect();
        if (box.left < bounds.left || box.right > bounds.right) return [button.textContent?.trim()];
        const elements = [button, ...button.querySelectorAll('span')];
        return elements.filter(el => el.clientWidth > 0 && (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight))
          .map(() => button.textContent?.trim());
      }));
      check(`LOG-3 S-17 button labels fit ${screen}/${lang}/${width}`, clipped.length === 0, clipped.join(' | '));
      if (screen === 'switch') {
        const announcements = (await page.getByRole('status').allTextContents()).filter(text => text.trim());
        check(`LOG-3 S-17 switch explanation announced once ${lang}/${width}`,
          await page.locator('.form-card [role="status"]').count() === 1 && announcements.length === 1);
      }
      await page.screenshot({ path: resolve(SHOTS, `log-3-${screen}-${lang}-${width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(viewport);
}

async function signsInWithARealCode(page: Page) {
  await requestCode(page, '?lang=fr');
  await codeField(page).fill(CODE);
  const valid = await codeField(page).evaluate((input: HTMLInputElement) => input.checkValidity());
  check('the code field accepts six digits', valid, await codeField(page).getAttribute('pattern') ?? 'no pattern');
  await page.screenshot({ path: resolve(SHOTS, 'step2.png') });
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL(`${ORIGIN}/example/`, { timeout: 15000 });
  check('a real code signs in and opens the editor', true);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('login.session.example') ?? '{}'));
  check('the session is stored for the editor', stored.backendName === 'github' && typeof stored.token === 'string');
  await sql("INSERT INTO membership(site_slug,user_id,role) VALUES ('choice','e2e-owner','owner')");
  const refused = await fetch(ORIGIN+'/choice/people/members',{headers:{Authorization:'Bearer '+stored.token}});
  check('a bound session cannot manage the other site',refused.status===403);
  const second = await page.context().newPage();
  await requestCode(second,'?lang=en');
  await codeField(second).fill(CODE); await second.locator('form button[type="submit"]').click();
  await second.locator('.sites').waitFor();
  await second.getByText('Choice', { exact: true }).locator('..').getByRole('button', { name: 'Open editor', exact: true }).click();
  await second.waitForURL(ORIGIN+'/choice/');
  const tokens = await second.evaluate(()=>[localStorage.getItem('login.session.example'),localStorage.getItem('login.session.choice')]);
  check('two sites keep distinct sessions in two tabs',!!tokens[0] && !!tokens[1] && JSON.parse(tokens[0]).token !== JSON.parse(tokens[1]).token);
  await page.evaluate(()=>localStorage.setItem('login.language','fr'));
  await page.reload(); await page.locator('a.login-people').waitFor();
  const retained = await page.evaluate(()=>JSON.parse(localStorage.getItem('sveltia-cms.user')!).token);
  check('the first tab restores only its site token',retained===stored.token);
  await second.goto(ORIGIN+'/?site=choice&switch=1&lang=en');
  await second.getByRole('button',{name:'Sign out and continue',exact:true}).click();
  await second.locator('#email').waitFor();
  const remaining=await second.evaluate(()=>[localStorage.getItem('login.session.example'),localStorage.getItem('login.session.choice')]);
  check('switching clears only the current site',!!remaining[0] && remaining[1]===null);
  const ended=await fetch(ORIGIN+'/auth/sites',{headers:{Authorization:'Bearer '+JSON.parse(tokens[1]!).token}});
  check('S-17 switching revokes the server session',ended.status===401);
  await second.close();
  await sql("DELETE FROM membership WHERE site_slug='choice'");
  await page.locator('a.login-people').waitFor({ timeout: 15000 });
  check('an Owner sees the People button', true);
  await page.setViewportSize({ width: 390, height: 844 });
  // On a phone the dock collapses to one bottommost FAB that expands the labeled FAB column on click.
  const toggle = page.locator('button.login-fab-toggle');
  await toggle.waitFor({ timeout: 5000 });
  const closedTrigger = await toggle.evaluate(button => {
    const box = button.getBoundingClientRect(), style = getComputedStyle(button);
    const items = document.querySelector('.login-dock-items')!;
    return { width: box.width, height: box.height, radius: style.borderRadius, itemsDisplay: getComputedStyle(items).display };
  });
  check('on a phone the dock starts collapsed to one circular FAB', closedTrigger.width === 48 && closedTrigger.height === 48 && closedTrigger.radius === '50%' && closedTrigger.itemsDisplay === 'none', JSON.stringify(closedTrigger));
  await toggle.click();
  await page.locator('a.login-people').waitFor({ state: 'visible', timeout: 5000 });
  const expanded = await page.locator('.login-dock').evaluate(dock => {
    const triggerBox = dock.querySelector('button.login-fab-toggle')!.getBoundingClientRect();
    const people = dock.querySelector('a.login-people')!;
    const iconEl = people.querySelector('.login-dock-icon')!;
    const labelEl = people.querySelector('.login-dock-label')!;
    const iconBox = iconEl.getBoundingClientRect(), labelBox = labelEl.getBoundingClientRect();
    const iconRadius = getComputedStyle(iconEl).borderRadius;
    const triggerCenterX = triggerBox.left + triggerBox.width / 2;
    const iconCenterX = iconBox.left + iconBox.width / 2;
    return {
      iconWidth: iconBox.width, iconHeight: iconBox.height, iconRadius,
      labelText: labelEl.textContent, labelLeftOfIcon: labelBox.right < iconBox.left,
      sameColumn: Math.abs(triggerCenterX - iconCenterX) <= 1,
      aboveTrigger: iconBox.bottom < triggerBox.top
    };
  });
  check('tapping the bottommost FAB expands People as a circular FAB in the same column with its label beside it',
    expanded.iconWidth === 44 && expanded.iconHeight === 44 && expanded.iconRadius === '50%'
      && expanded.labelText === 'Personnes' && expanded.labelLeftOfIcon && expanded.sameColumn && expanded.aboveTrigger,
    JSON.stringify(expanded));
  await page.screenshot({ path: resolve(SHOTS, 'people-fab.png') });
  const shown = (hash: string) => page.evaluate(async value => { location.hash = value; await new Promise(done => setTimeout(done, 50)); return getComputedStyle(document.querySelector('.login-dock')!).display !== 'none'; }, hash);
  check('the dock stays off an open entry', !await shown('#/collections/pages/entries/area') && await shown('#/collections/pages'));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${ORIGIN}/example/people`);
  await page.getByText(OWNER).first().waitFor({ timeout: 15000 });
  check('the People page lists this site', true);
  await page.screenshot({ path: resolve(SHOTS, 'people.png') });
  await switchActionsFit(page);
  await page.evaluate(() => localStorage.clear());
}

async function refusesAWrongCode(page: Page) {
  await requestCode(page, '?site=example&lang=en');
  await codeField(page).fill('000000');
  await page.locator('form button[type="submit"]').click();
  await page.locator('#code-error').filter({ hasText: /That code did not work/i }).waitFor({ timeout: 10000 });
  check('a wrong code is refused with a message', page.url().includes('/?'));
  const message = await page.locator('#code-error').innerText();
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.locator('#sign-in').click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
  }
  await codeField(page).fill(CODE); await page.locator('#sign-in').click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
  check('S-6 real exhausted code has the same message as a wrong code', await page.locator('#code-error').innerText() === message);
  await page.getByRole('button', { name: 'Change email address', exact: true }).click();
  await requestCode(page, '?site=example&lang=en');
  await sql("UPDATE verification SET expiresAt = '2000-01-01T00:00:00.000Z' WHERE identifier = 'sign-in-otp-" + OWNER + "'");
  await codeField(page).fill(CODE); await page.locator('#sign-in').click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
  check('S-6 real expired code has the same message as a wrong code', await page.locator('#code-error').innerText() === message);

}

async function keepsItsPlaceWhenLanguageChanges(page: Page) {
  await page.evaluate(() => { for (const key of Object.keys(sessionStorage)) sessionStorage.removeItem(key); });
  await requestCode(page, '?site=example&lang=fr');
  await page.goto(`${ORIGIN}/?site=example&lang=es`);
  await codeField(page).waitFor({ timeout: 10000 });
  const lang = await page.evaluate(() => document.documentElement.lang);
  check('changing language keeps step two', lang === 'es');
}

/** LOG-2, S-1 to S-12: browser-only clock and intercepted replies cannot ship in the app. */
async function forgivingCodeEntry(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.clock.install();
  let sendStatus = 200;
  let checkStatus = 400;
  let lastOtp = '';
  await page.route('**/auth/api/email-otp/send-verification-otp', route => route.fulfill({ status: sendStatus, json: {}, headers: sendStatus === 429 ? { 'X-Retry-After': '61' } : {} }));
  await page.route('**/auth/api/sign-in/email-otp', route => {
    lastOtp = route.request().postDataJSON().otp;
    return route.fulfill({ status: checkStatus, json: {} });
  });
  await page.goto(ORIGIN + '/?lang=en');
  await page.locator('#email').fill(OWNER);
  sendStatus = 500;
  await page.locator('form button[type="submit"]').click();
  await page.getByRole('status').filter({ hasText: 'We could not process' }).waitFor();
  check('S-2 failed send returns focus to Email', await page.locator('#email').evaluate(el => document.activeElement === el));
  sendStatus = 200;
  await page.locator('form button[type="submit"]').click();
  await codeField(page).waitFor();
  check('S-4 no alert is present before a code error', await page.getByRole('alert').count() === 0 && await page.locator('#code-error').count() === 0);
  await codeField(page).fill('not a code');
  await page.keyboard.press('Enter');
  await page.getByRole('alert').filter({ hasText: 'Enter the 6-digit code' }).waitFor();
  const firstFormat = await page.locator('#code-error').elementHandle();
  await page.keyboard.press('Enter');
  await page.waitForFunction(el => !el!.isConnected, firstFormat);
  check('S-4 repeated format failure replaces its single alert without duplicate status text', await page.getByRole('alert').count() === 1 && !(await page.locator('.message').innerText()).includes(await page.locator('#code-error').innerText()));
  for (const pasted of ['123456', ' 123456', '123 456', '000123']) {
    await codeField(page).fill(pasted);
    await page.locator('#sign-in').click();
    await page.locator('#code-error').filter({ hasText: 'That code did not work' }).waitFor();
    check('S-4 phone paste reaches the check intact', lastOtp === pasted.replaceAll(' ', ''));
  }
  const neutralFailure = await page.locator('#code-error').innerText();
  for (const cause of ['wrong', 'expired', 'exhausted']) {
    const previousError = await page.locator('#code-error').elementHandle();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
    await page.waitForFunction(el => !el!.isConnected, previousError);
    check('S-6 identical UI for ' + cause + ' 400', await page.locator('#code-error').innerText() === neutralFailure);
    check('S-6 repeated refusal has one fresh alert and no duplicate status', await page.locator('#code-error').getAttribute('role') === 'alert' && await page.getByRole('alert').count() === 1 && !(await page.locator('.message').innerText()).includes(neutralFailure));
  }
  check('S-6 refusal associates the error and selects the digits', await codeField(page).getAttribute('aria-describedby') === 'code-error' && await codeField(page).getAttribute('aria-invalid') === 'true' && await codeField(page).evaluate((el: HTMLInputElement) => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length));
  checkStatus = 500;
  await page.locator('#sign-in').click();
  await page.getByRole('status').filter({ hasText: 'We could not process' }).waitFor();
  check('S-7 lost check keeps digits with a request failure', await codeField(page).inputValue() === '000123');
  sendStatus = 500;
  await page.getByRole('button', { name: 'Request another code', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'We could not process' }).waitFor();
  check('S-8 failed resend keeps digits and restores recovery focus', await codeField(page).inputValue() === '000123' && await page.getByRole('button', { name: 'Request another code', exact: true }).evaluate(el => document.activeElement === el));
  sendStatus = 429;
  await page.getByRole('button', { name: 'Request another code', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '2 minutes' }).waitFor();
  check('S-12 authoritative wait is rounded up', await codeField(page).inputValue() === '000123');
  sendStatus = 200;
  await page.getByRole('button', { name: 'Request another code', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Request received' }).waitFor();
  check('S-8 accepted resend clears digits and focuses field', await codeField(page).inputValue() === '' && await codeField(page).evaluate(el => el === document.activeElement));
  await codeField(page).fill('123456');
  await page.locator('#sign-in').focus();
  await page.clock.fastForward(300250);
  check('S-10 deadline keeps Code, digits, disabled submit and recovery focus', await codeField(page).inputValue() === '123456' && await page.locator('#sign-in').isDisabled() && await page.getByRole('button', { name: 'Request another code', exact: true }).evaluate(el => el === document.activeElement));
  check('S-10 expiry has one alert and no duplicate status', await page.locator('#code-error').getAttribute('role') === 'alert' && await page.getByRole('alert').count() === 1 && !(await page.locator('.message').innerText()).includes(await page.locator('#code-error').innerText()));
  await page.screenshot({ path: resolve(SHOTS, 'log-2-expired-390.png') });
  const clearance = await page.evaluate(() => ({ heading: document.querySelector('h1')!.getBoundingClientRect().top, header: document.querySelector('header')!.getBoundingClientRect().bottom, scroll: scrollY }));
  check('S-10 expired heading clears the fixed header at 390 px', clearance.heading >= clearance.header, JSON.stringify(clearance));
  await page.reload(); await codeField(page).waitFor();
  check('S-11 reload restores expired context without digits', await codeField(page).inputValue() === '' && await page.locator('#sign-in').isDisabled());
  await page.getByRole('button', { name: 'Request another code', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Request received' }).waitFor();
  await page.clock.fastForward(300250);
  check('S-10 expiry alerts while the code field keeps focus', await codeField(page).evaluate(el => document.activeElement === el) && await page.locator('#code-error').getAttribute('role') === 'alert' && await page.getByRole('alert').count() === 1);

  await page.goto(ORIGIN + '/?lang=fr'); await codeField(page).waitFor();
  check('S-11 locale change restores expired address', (await page.locator('.lead').innerText()).includes(OWNER) && await page.locator('#sign-in').isDisabled());
  await page.clock.fastForward(1800250); await page.reload();
  await page.locator('#email').waitFor();
  check('S-11 long after deadline restores empty Email', await page.locator('#email').inputValue() === '');
  await page.locator('#email').fill(OWNER); await page.locator('form button[type="submit"]').click();
  await codeField(page).waitFor(); await codeField(page).fill('123456');
  await page.locator('.step-actions button').last().click(); await page.locator('#email').waitFor();
  check('S-9 changing email keeps the address, clears pending and focuses Email', await page.locator('#email').inputValue() === OWNER && await page.locator('#email').evaluate(el => document.activeElement === el) && await page.evaluate(() => sessionStorage.getItem('login.pending')) === null);
  await context.close();
  const blocked = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await blocked.addInitScript(() => {
    for (const name of ['sessionStorage', 'localStorage']) Object.defineProperty(window, name, { get() { throw new DOMException('Blocked', 'SecurityError'); } });
  });
  const b = await blocked.newPage();
  await b.route('**/auth/api/email-otp/send-verification-otp', route => route.fulfill({ json: {} }));
  await b.goto(ORIGIN + '/?lang=en'); await b.locator('#email').fill(OWNER);
  await b.locator('form button[type="submit"]').click(); await codeField(b).waitFor();
  await b.getByRole('status').filter({ hasText: 'This browser cannot keep' }).waitFor();
  await b.getByRole('button', { name: 'Request another code', exact: true }).click();
  await b.getByRole('status').filter({ hasText: 'Request received' }).waitFor();
  check('S-1 blocked storage permits resend with one warning', (await b.locator('main').innerText()).split('This browser cannot keep').length === 2);
  await blocked.close();
}

/** Review regressions: retain the sent address and clear warnings after recovery or Sites. */
async function pendingStorageRecovery(browser: Browser) {
  for (const destination of ['save', 'sites']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(() => {
      Reflect.set(window, 'blockPending', true);
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (this === sessionStorage && key === 'login.pending' && Reflect.get(window, 'blockPending')) throw new DOMException('Blocked', 'SecurityError');
        return set.call(this, key, value);
      };
    });
    const page = await context.newPage();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/auth/api/email-otp/send-verification-otp', async route => { await gate; await route.fulfill({ json: {} }); });
    await page.route('**/auth/api/sign-in/email-otp', route => route.fulfill({ json: {}, headers: { 'set-auth-token': 'test-only-token' } }));
    await page.route('**/auth/sites', route => route.fulfill({ json: [] }));
    await page.goto(ORIGIN + '/?lang=en');
    await page.locator('#email').fill(OWNER); await page.locator('form button[type="submit"]').click();
    await page.locator('#email').fill('edited@example.test'); release();
    await codeField(page).waitFor();
    await page.getByRole('status').filter({ hasText: 'This browser cannot keep' }).waitFor();
    check('S-1 in-flight email edits cannot change the accepted recipient', (await page.locator('.lead').innerText()).includes(OWNER));
    if (destination === 'save') {
      await page.evaluate(() => Reflect.set(window, 'blockPending', false));
      await page.getByRole('button', { name: 'Request another code', exact: true }).click();
      await page.getByRole('status').filter({ hasText: 'Request received' }).waitFor();
      check('S-1 successful save clears the storage warning and stores the sent address', !(await page.locator('main').innerText()).includes('This browser cannot keep') && await page.evaluate(() => JSON.parse(sessionStorage.getItem('login.pending')!).email) === OWNER);
    } else {
      await codeField(page).fill('123456'); await page.locator('#sign-in').click(); await page.getByRole('heading', { name: /No website is linked/ }).waitFor();
      check('S-5 Sites clears the pending storage warning', !(await page.locator('main').innerText()).includes('This browser cannot keep'));
    }
    await context.close();
  }
}

// LOG-9 is startup only: no S-*, H-* or A-* proof transition is changed.
async function checkStartupState(page: Page, mode: string, path: string, lang: 'fr' | 'en' | 'es', text: readonly string[]) {
  const missing = path === '/missing/';
  if (mode === 'boot-blocked') {
    check(`LOG-9 boot and app blocked ${path} ${lang}: loading sentence stays visible (no failure report without boot.js)`, await page.getByRole('status').isVisible() && (await page.getByRole('status').innerText()).length > 10);
  } else if (mode === 'nojs') {
    check(`LOG-9 nojs ${path} ${lang}: instruction`, missing ? (await page.locator('noscript').innerText()).length > 10 : await page.locator('noscript').innerText() === text[1]);
    check(`LOG-9 nojs ${path} ${lang}: no loading loop`, !await page.getByRole('status').isVisible());
  } else {
    const failure = missing ? { fr: 'Impossible de charger cette page. Rechargez la page ou contactez Yesid.', en: 'We could not load this page. Reload the page or contact Yesid.', es: 'No pudimos cargar esta página. Recarga la página o contacta a Yesid.' }[lang] : text[0];
    await page.waitForFunction(text => document.querySelector('[data-startup-failure]')?.textContent === text, failure);
    check(`LOG-9 ${mode} ${path} ${lang}: failure and reload`, await page.getByRole('status').innerText() === failure
      && await page.getByRole('link', { name: text[2], exact: true }).isVisible());
  }
}

async function startupRecovery(browser: Browser) {
  const copy = {
    fr: ['Impossible de charger la connexion. Rechargez la page ou contactez Yesid.', 'Activez JavaScript pour vous connecter. Rechargez ensuite cette page.', 'Recharger'],
    en: ['We could not load sign-in. Reload the page or contact Yesid.', 'Enable JavaScript to sign in. Then reload this page.', 'Reload'],
    es: ['No pudimos cargar el inicio de sesión. Recarga la página o contacta a Yesid.', 'Activa JavaScript para iniciar sesión. Luego recarga esta página.', 'Recargar']
  };
  for (const lang of ['fr', 'en', 'es'] as const) {
    for (const mode of ['blocked', 'throwing', 'mount', 'boot-blocked', 'nojs']) {
      const context = await browser.newContext({ javaScriptEnabled: mode !== 'nojs', viewport: { width: 390, height: 844 } });
      try {
        const page = await context.newPage();
        if (mode === 'boot-blocked') await page.route('**/login/boot.js', route => route.abort());
        if (mode === 'blocked' || mode === 'boot-blocked') await page.route('**/login/build/app.js', route => route.abort());
        if (mode === 'throwing') await page.route('**/login/build/app.js', route => route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("Forced startup failure");' }));
        if (mode === 'mount') await page.addInitScript(() => {
          const append = Node.prototype.appendChild;
          Node.prototype.appendChild = function<T extends Node>(node: T): T {
            const result = append.call(this, node) as T;
            if (this instanceof Element && this.id === 'app') throw new Error('Forced mount failure');
            return result;
          };
        });
        for (const path of ['/', '/auth/popup', '/account', '/example/people', '/missing/']) {
          await page.goto(`${ORIGIN}${path}?lang=${lang}`);
          check(`LOG-9 ${mode} ${path} ${lang}: language`, await page.locator('html').getAttribute('lang') === lang);
          await checkStartupState(page, mode, path, lang, copy[lang]);
          await page.screenshot({ path: resolve(SHOTS, `startup-${mode}-${lang}-${path.replaceAll('/', '') || 'home'}.png`), fullPage: true });
        }
        if (mode === 'blocked') {
          await page.unroute('**/login/build/app.js');
          await page.goto(`${ORIGIN}/?lang=${lang}`);
          await page.locator('#email').waitFor();
          check(`LOG-9 ${lang}: fallback removed after mount`, await page.locator('[data-startup-failure]').count() === 0);
        }
      } finally { await context.close(); }
    }
  }
}

async function startupEffectAndIsolation(browser: Browser) {
  const context = await browser.newContext({ locale: 'en-US' });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'lang')!;
      let failed = false;
      Object.defineProperty(HTMLElement.prototype, 'lang', {
        get() { return descriptor.get!.call(this); },
        set(value: string) {
          descriptor.set!.call(this, value);
          if (!failed && document.querySelector('#app .login-chrome')) {
            failed = true;
            throw new Error('Forced initial effect failure');
          }
        }
      });
    });
    await page.goto(ORIGIN + '/');
    await page.waitForFunction(() => document.documentElement.dataset.startup === 'failed');
    check('LOG-9 initial effect failure restores French fallback and lang', await page.locator('html').getAttribute('lang') === 'fr'
      && (await page.getByRole('status').innerText()).startsWith('Impossible de charger') && await page.locator('#email').count() === 0);
  } finally { await context.close(); }
  const clean = await browser.newContext();
  try {
    const page = await clean.newPage();
    await page.route('**/login/build/app.js', async route => {
      await page.evaluate(() => {
        document.querySelector('link[href="/login/fonts.css"]')!.dispatchEvent(new Event('error'));
        window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { promise: Promise.resolve(), reason: 'unrelated' }));
      });
      check('LOG-9 unrelated resource/rejection leaves loading intact', await page.locator('html').getAttribute('data-startup') === 'loading');
      // A normal load paints only the page until the app mounts; the fallback card waits for a slow load.
      check('a loading page shows no startup card at first', !await page.locator('.startup-state').isVisible());
      await page.waitForTimeout(1_700);
      check('a slow load shows the startup card', await page.locator('.startup-state').isVisible() && await page.getByRole('status').isVisible());
      await route.continue();
    });
    await page.goto(ORIGIN + '/?lang=en'); await page.locator('#email').waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('login-startup-failed')));
    check('LOG-9 successful mount stops startup listeners', await page.locator('html').getAttribute('data-startup') === 'mounted'
      && await page.locator('[data-startup-failure]').count() === 0);
    await page.route('**/editor/boot.js', route => route.abort());
    await page.goto(ORIGIN + '/example/');
    check('LOG-9 editor receives no startup marker', await page.locator('html').getAttribute('data-startup') === null);
  } finally { await clean.close(); }
}

async function legalInitialFragment(page: Page) {
  await page.addInitScript(() => {
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function(options) {
      if (this.id) document.documentElement.dataset.legalScrollCopies = String(document.querySelectorAll(`[id="${this.id}"]`).length);
      original.call(this, options);
    };
  });
  for (const kind of ['privacy', 'terms'] as const) {
    const id = ({ privacy, terms })[kind].en.sections[1].id;
    for (const lang of ['fr', 'en', 'es']) {
      await page.goto(`${ORIGIN}/legal/${kind}?lang=${lang}#${id}`);
      await page.locator('[data-testid="footer"]').waitFor();
      await page.waitForFunction(id => {
        const top = document.getElementById(id)!.getBoundingClientRect().top;
        return top >= 0 && top < 200;
      }, id);
      check(`LOG-9 ${kind} ${lang}: initial hash scrolls after mount without duplicate ids`,
        await page.locator(`#${id}`).count() === 1 && await page.locator('html').getAttribute('data-legal-scroll-copies') === '1');
    }
  }
}

async function legalWithoutJavaScript(browser: Browser) {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    for (const [kind, pages] of Object.entries({ privacy, terms })) {
      for (const lang of ['fr', 'en', 'es'] as const) {
        await page.goto(`${ORIGIN}/legal/${kind}?lang=${lang}`);
        const text = pages[lang];
        check(`LOG-8: ${kind} ${lang} has its language without JS`, await page.locator('html').getAttribute('lang') === lang);
        check(`LOG-8: ${kind} ${lang} has full text without JS`, (await page.locator('h1').innerText()) === text.title
          && (await page.getByTestId('legal-body').innerText()).includes(text.sections.at(-1)!.paragraphs![0]));
        check(`LOG-8: ${kind} ${lang} date and back link`, await page.locator('time').getAttribute('datetime') === LEGAL_UPDATED
          && await page.locator(`a[href="/?lang=${lang}"]`).count() === 1);
        await page.screenshot({ path: resolve(SHOTS, `legal-nojs-${kind}-${lang}.png`), fullPage: true });
        for (const section of text.sections) {
          check(`LOG-8: ${kind} ${lang} section ${section.id}`, await page.locator(`#${section.id}`).count() === 1);
        }
        await page.locator('.legal-toc a').last().click();
        check(`LOG-8: ${kind} ${lang} contents jump`, new URL(page.url()).hash === '#' + text.sections.at(-1)!.id);
        await page.locator(`a[href="/?lang=${lang}"]`).click();
        check(`LOG-8: ${kind} ${lang} back to sign-in`, new URL(page.url()).pathname === '/');
      }
    }
  } finally { await context.close(); }
}

async function legalLanguageHash(page: Page) {
  for (const kind of ['privacy', 'terms'] as const) {
    const id = ({ privacy, terms })[kind].en.sections.at(-1)!.id;
    for (const lang of ['fr', 'en', 'es']) {
      await page.goto(`${ORIGIN}/legal/${kind}?lang=${lang}`);
      await page.locator('[data-testid="footer"]').waitFor();
      await page.locator(`.legal-toc a[href="#${id}"]`).click();
      await page.locator(`[data-testid="language-toggle"][href$="#${id}"]`).waitFor();
      const href = await page.locator('[data-testid="language-toggle"]').getAttribute('href');
      check(`LOG-8: ${kind} ${lang} language link keeps fragment`, !!href && new URL(href, ORIGIN).hash === '#' + id);
      await page.locator('[data-testid="language-toggle"]').click();
      await page.locator('[data-testid="footer"]').waitFor();
      check(`LOG-8: ${kind} language reload keeps section`, new URL(page.url()).hash === '#' + id
        && await page.locator(`#${id}`).count() === 1);
    }
  }
}

async function navbarIsWhole(page: Page) {
  await page.evaluate(() => { for (const key of Object.keys(sessionStorage)) sessionStorage.removeItem(key); });
  await page.goto(`${ORIGIN}/?lang=fr`);
  await page.locator('#email').waitFor();
  const waitSettled = () => page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      document.getAnimations()
        .filter(a => a.effect?.getTiming().iterations !== Infinity)
        .map(a => a.finished.catch(() => {}))
    );
  });
  await waitSettled();
  await page.mouse.move(640, 500);
  await waitSettled();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await log11Chrome(page, String(width), check);
  }
  const header = page.locator('[data-slot="site-header"], header').first();
  await header.screenshot({ path: resolve(SHOTS, 'navbar.png') });
  check('the header names the product', (await page.locator('[data-slot="wordmark"]').first().innerText()).replace(/\s/g, '') === 'yesid.');
  check('the footer is the shared one', await page.locator('[data-testid="footer"]').count() === 1);
  check('the sign-in page keeps the construction props', await page.locator('.construction-ground').count() === 1);
  for (const path of ['legal/privacy', 'nope/']) {
    await page.goto(`${ORIGIN}/${path}?lang=fr`); await page.locator('[data-testid="footer"]').waitFor();
    check(`no construction props on /${path}`, await page.locator('.construction-ground').count() === 0);
  }
  await page.goto(`${ORIGIN}/legal/privacy?lang=en`); await page.locator('[data-testid="page-legal"]').waitFor();
  check('legal pages follow the yesid.dev reading layout', await page.locator('h1').innerText() === 'Privacy Policy' && (await page.locator('[data-testid="legal-body"] h2').first().getAttribute('id')) === 'who-i-am' && await page.locator('.legal-toc').count() === 1 && (await page.locator('[data-testid="legal-body"]').innerText()).includes('Last updated: ' + legalDate('en')));
  const moved = await fetch(`${ORIGIN}/privacy?lang=fr`, { redirect: 'manual' });
  check('the first legal addresses redirect', moved.status === 301 && moved.headers.get('location') === `${ORIGIN}/legal/privacy?lang=fr`);
  await page.goto(`${ORIGIN}/?lang=fr`); await page.locator('#email').waitFor();
  const middle = await page.evaluate(() => {
    const main = document.querySelector('main')!.getBoundingClientRect(), shell = document.querySelector('.shell')!.getBoundingClientRect();
    const clearance = parseFloat(getComputedStyle(document.querySelector('.shell')!).paddingTop);
    return { gap: Math.abs((main.top + main.bottom) / 2 - (shell.top + clearance + shell.bottom) / 2), fits: main.bottom <= innerHeight };
  });
  check('the sign-in form sits in the middle of the first screen', middle.gap < 2 && middle.fits, JSON.stringify(middle));
  await page.screenshot({ path: resolve(SHOTS, 'home.png') });
  const box = await page.locator('[data-slot="theme-toggle"]').boundingBox();
  check('the theme toggle is a usable size', !!box && box.height >= TAP_MIN && box.width >= TAP_MIN);
  // The content no longer claims a viewport of its own: on a short laptop screen it takes what it needs (it ends where
  // the shell ends, and neither sets a min-height), and the props, then the footer, follow right after it. Only the
  // page frame fills short pages, so the footer sits as close to the fold as the form allows.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 1366, height: 768 });
  const fold = await page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const shell = box('.shell'), main = box('main'), ground = box('.construction-ground'), footer = box('[data-testid="footer"]');
    const minHeights = ['.shell', 'main'].map(selector => getComputedStyle(document.querySelector(selector)!).minHeight);
    return { shell: shell.height, main: main.bottom, shellBottom: shell.bottom, ground: [ground.top, ground.bottom], footer: footer.top, innerHeight, minHeights };
  });
  check('the sign-in content takes what it needs and the footer follows the props', fold.minHeights.every(value => value === 'auto' || value === '0px')
    && Math.abs(fold.main - fold.shellBottom) < 1 && Math.abs(fold.ground[0] - fold.shellBottom) < 1 && Math.abs(fold.footer - fold.ground[1]) < 1, JSON.stringify(fold));
  // A short laptop screen shows the header, the form, the props and the top of the footer at once.
  check('the footer starts on the first screen at 1366x768', fold.footer < fold.innerHeight, JSON.stringify(fold));
  await page.reload(); await page.locator('#email').waitFor();
  const shift = await page.evaluate(() => new Promise<number>(done => {
    let total = 0;
    new PerformanceObserver(list => { for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!entry.hadRecentInput) total += entry.value; })
      .observe({ type: 'layout-shift', buffered: true });
    setTimeout(() => done(total), 500);
  }));
  check('the first load does not shift the layout', shift === 0, String(shift));
  await page.setViewportSize(viewport);
}


async function invitationFlow(page: Page) {
  await requestCode(page, '?site=example&lang=en');
  await codeField(page).fill(CODE); await page.locator('form button[type="submit"]').click();
  await page.waitForURL(`${ORIGIN}/example/`);
  await page.goto(`${ORIGIN}/example/people?lang=en`);
  await page.locator('#email').fill('employee@example.test');
  await page.locator('form button[type="submit"]').click();
  check('adding requires a double-check', await page.locator('.confirm-address').innerText() === 'employee@example.test?');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  check('Back sends and stores nothing', (await sql("SELECT count(*) AS remaining FROM user WHERE email='employee@example.test'")).includes('"remaining": 0'));
  await page.locator('form button[type="submit"]').click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.getByText('Pending', { exact: true }).waitFor();
  const employee = await (await page.context().browser()!.newContext()).newPage();
  await requestCode(employee, '?site=example&lang=en', 'employee@example.test');
  await codeField(employee).fill(CODE); await employee.locator('form button[type="submit"]').click();
  await employee.waitForURL(`${ORIGIN}/example/`);
  await page.reload(); await page.locator('li').filter({ hasText: 'employee@example.test' }).getByText('Confirmed', { exact: true }).waitFor();
  await page.locator('li').filter({ hasText: 'employee@example.test' }).getByRole('button').click();
  await page.getByRole('group').getByRole('button', { name: 'Remove', exact: true }).click();
  await page.locator('li').filter({ hasText: 'employee@example.test' }).waitFor({ state: 'detached' });
  await employee.context().close();
}
// LOG-4 changes People only; existing journeys retain S-1/S-5 and H-1/H-2 coverage.
async function peopleCorrectness(page: Page) {
  // LOG-4 owns its context and session; later scenarios retain their original browser state.
  const context = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const isolated = await context.newPage();
    await sql("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('e2e-people','E2E People','employee@example.test',1,datetime('now'),datetime('now')); INSERT INTO membership (site_slug,user_id,role) VALUES ('example','e2e-people','owner')");
    await requestCode(isolated, '?site=example&lang=fr', 'employee@example.test');
    await codeField(isolated).fill(CODE);
    await isolated.locator('form button[type="submit"]').click();
    await isolated.waitForURL(`${ORIGIN}/example/`);
    await peopleCorrectnessChecks(isolated);
  } finally { await context.close(); }
}
async function peopleCorrectnessChecks(page: Page) {
  const members = Array.from({ length: 25 }, (_, i) => ({ id: `synthetic-${i}`, email: `person${i}@example.test`, role: 'employee', status: 'active', lastEdit: null }));
  // Unit tests cover the full 3-locale controller matrix; keep DOM/focus/screenshot verification on desktop+mobile EN and narrow FR.
  for (const [lang, width] of [['en', 390], ['en', 1280], ['fr', 390]] as const) {
    const text = peopleCopy[lang];
    await page.setViewportSize({ width, height: 844 });
    let mode = 'unchanged';
    await page.route('**/example/people/members', route => route.request().method() === 'GET'
      ? route.fulfill(['load', 'mail-load'].includes(mode) ? { status: 502, json: {} } : { json: mode === 'single' ? members.slice(0, 1) : members })
      : route.fulfill(mode === 'update' ? { status: 502, json: {} } : { json: { success: true, outcome: mode.startsWith('mail') ? 'added' : 'unchanged', status: mode === 'pending' ? 'pending' : 'active', emailSent: false } }));
    await page.goto(`${ORIGIN}/example/people?lang=${lang}`);
    const first = page.locator('.people-list li').first();
    const remove = first.getByRole('button').last();
    await remove.click();
    const question = first.getByRole('group');
    await question.waitFor();
    check(`LOG-4 row 1 question visible ${lang}/${width}`, await question.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
    check(`LOG-4 focus enters question ${lang}/${width}`, await question.evaluate(el => el === document.activeElement));
    await page.screenshot({ path: resolve(SHOTS, `log-4-${lang}-${width}.png`) });
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
    check(`LOG-4 cancel restores focus ${lang}/${width}`, await remove.evaluate(el => el === document.activeElement));
    await remove.click();
    await page.locator('.people-list li').nth(1).getByRole('button').last().click();
    check(`LOG-4 only one question ${lang}/${width}`, await page.locator('.people-list [role="group"]').count() === 1 && await first.getByRole('group').count() === 0);
    await page.locator('.people-list [role="group"]').getByRole('button').last().click();
    if (width === 390) await lastPeopleQuestion(page, lang);
    const submit = async () => {
      await page.locator('#email').fill('person0@example.test');
      await page.locator('form button[type="submit"]').click();
      await page.locator('.people-add [role="group"]').getByRole('button').first().click();
      if (mode === 'update') await page.getByRole('status').filter({ hasText: text.failed }).waitFor();
      else await page.locator('#email').waitFor();
    };
    await submit();
    await page.getByRole('status').filter({ hasText: text.unchanged }).waitFor();
    check(`LOG-4 unchanged result ${lang}/${width}`, await page.getByRole('status').innerText() === text.unchanged);
    await remove.click();
    check(`LOG-4 clears old result ${lang}/${width}`, await page.getByRole('status', { includeHidden: true }).textContent() === '');
    await first.getByRole('group').getByRole('button').last().click();
    mode = 'mail'; await submit();
    const link = page.getByRole('status').getByRole('link'); await link.waitFor();
    check(`LOG-4 shareable link ${lang}/${width}`, await link.getAttribute('href') === ORIGIN + '/example/');
    await peopleOutcomeChecks(page, lang, width, value => { mode = value; }, submit);
    mode = 'update'; await submit();
    const updateFailure = await page.getByRole('status').innerText();
    mode = 'single'; await page.reload(); await page.locator('#email').waitFor();
    check(`LOG-4 singular count ${lang}/${width}`, (await page.locator('#people-count').textContent())?.trim() === `1 ${text.singular}`);
    check(`LOG-4 no edit on record ${lang}/${width}`, await page.locator('.person-meta').innerText() === text.never);
    mode = 'load'; await page.reload(); await page.locator('[data-slot="error-page"]').waitFor();
    check(`LOG-4 separate load/update failures ${lang}/${width}`, !(await page.locator('[data-slot="error-page"]').innerText()).includes(updateFailure));
    await page.unroute('**/example/people/members');
  }
  await page.setViewportSize({ width: 390, height: 844 });
}
async function lastPeopleQuestion(page: Page, lang: Locale) {
  const row = page.locator('.people-list li').nth(24);
  const remove = row.getByRole('button').last();
  await remove.click();
  const question = row.getByRole('group'); await question.waitFor();
  check(`LOG-4 row 25 question visible ${lang}/390`, await question.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
  check(`LOG-4 focus enters row 25 question ${lang}/390`, await question.evaluate(el => el === document.activeElement));
  await page.screenshot({ path: resolve(SHOTS, `log-4-row25-${lang}-390.png`) });
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
  check(`LOG-4 row 25 cancel restores focus ${lang}/390`, await remove.evaluate(el => el === document.activeElement));
}
async function peopleOutcomeChecks(page: Page, lang: Locale, width: number, setMode: (mode: string) => void, submit: () => Promise<void>) {
  const text = peopleCopy[lang];
  setMode('pending'); await submit();
  await page.getByRole('status').filter({ hasText: text.pendingInvitation }).waitFor();
  check(`LOG-4 unchanged pending invitation ${lang}/${width}`, await page.getByRole('status').innerText() === text.pendingInvitation);
  setMode('mail-load'); await submit();
  const status = page.getByRole('status'), link = status.getByRole('link'); await link.waitFor();
  await status.getByText(text.loadFailed, { exact: true }).waitFor();
  check(`LOG-4 refresh failure follows editor link ${lang}/${width}`, await link.evaluate((el, message) => el.parentElement?.nextElementSibling?.textContent === message, text.loadFailed));
  setMode('unchanged'); await submit();
  check(`LOG-4 next action clears refresh failure ${lang}/${width}`, !(await status.innerText()).includes(text.loadFailed) && await status.getByRole('link').count() === 0);
}
// LOG-5: A-1/A-2/A-4/A-5/A-8/A-9 DOM/focus/screenshot checks; unit tests exhaustively verify all 3 locales.
async function accountCorrectness(browser: Browser) {
  for (const lang of ['en'] as const) {
    const text = accountCopy[lang];
    const common = copy[lang];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(() => localStorage.setItem('login.session.example', JSON.stringify({ token: 'account-test' })));
    const page = await context.newPage();
    let restoreStatus = 503, accessStatus = 200, status = 500, waitHeader = true, calls = 0, lastOtp = '', malformed = false, lost = false;
    await page.route('**/auth/api/get-session', route => route.fulfill({ status: restoreStatus, json: { session: {}, user: { id: 'account-user', email: 'current@example.test' } } }));
    await page.route('**/account', route => route.request().headers().authorization
      ? route.fulfill({ status: accessStatus, json: {} }) : route.continue());
    await page.route('**/auth/security', route => route.fulfill({ json: { email: 'current@example.test', confirmedFor: 0, passkeys: [] } }));
    await page.route('**/auth/connections', route => route.fulfill({ json: [] }));
    await page.route('**/auth/sites', route => route.fulfill({ json: [{ slug: 'example' }] }));
    await page.route('**/auth/api/email-otp/*', route => {
      calls++; lastOtp = route.request().postDataJSON().otp || '';
      if (lost) return route.abort();
      return route.fulfill({ status, json: malformed ? {} : { success: true }, headers: status === 429 && waitHeader ? { 'X-Retry-After': '61' } : {} });
    });
    const submit = () => page.locator('form button[type="submit"]').click();
    await page.goto(`${ORIGIN}/account?site=example&lang=${lang}`);
    const retry = page.getByRole('button', { name: text.retry, exact: true });
    await retry.waitFor();
    check(`A-1 failed restore disables every field ${lang}`, await page.locator('#email').isDisabled() && await page.locator('form button').isDisabled());
    check(`A-1 failed restore holds no sign-in method placeholders ${lang}`, await page.locator('main [data-slot="skeleton"]').count() === 0);
    restoreStatus = 200; await retry.click(); await page.locator('#email:enabled').waitFor();
    await page.getByRole('button', { name: accountCopy[lang].passkeyAdd, exact: true }).waitFor();
    check(`A-1 retry loads the sign-in methods ${lang}`, await page.locator('main [data-slot="skeleton"]').count() === 0);
    await page.locator('#email').fill('new@example.test');
    await page.goto(`${ORIGIN}/account?site=example&lang=fr`);
    await page.locator('#email:enabled').waitFor();
    check(`A-8 address survives language reload ${lang}`, await page.locator('#email').inputValue() === 'new@example.test');
    await page.goto(`${ORIGIN}/account?site=example&lang=${lang}`); await page.locator('#email:enabled').waitFor();
    await submit(); await page.getByRole('status').filter({ hasText: text.sendFailed }).waitFor();
    check(`A-2 failure before code names sending ${lang}`, await page.getByRole('alert').count() === 0 && await page.locator('#email').inputValue() === 'new@example.test' && await page.locator('#email').evaluate(el => document.activeElement === el));
    for (const failure of ['malformed', 'lost']) {
      status = 200; malformed = failure === 'malformed'; lost = failure === 'lost'; await submit();
      await page.getByRole('status').filter({ hasText: text.sendFailed }).waitFor();
      check(`A-2 address ${failure} reply restores focus ${lang}`, await page.locator('#email').evaluate(el => document.activeElement === el));
    }
    malformed = false; lost = false;
    status = 429; await submit();
    const expectedWait = throttleMessage(lang, 2);
    await page.getByRole('status').filter({ hasText: expectedWait }).waitFor();
    check(`A-2 S-12 authoritative wait and email focus ${lang}`, await page.locator('.message').innerText() === expectedWait && await page.locator('#email').evaluate(el => document.activeElement === el));
    waitHeader = false; await submit();
    await page.getByRole('status').filter({ hasText: common.rate }).waitFor();
    status = 200; await submit(); await codeField(page).waitFor();
    check(`A-3 both addresses named ${lang}`, (await page.locator('main').innerText()).includes('current@example.test') && (await page.locator('main').innerText()).includes('new@example.test'));
    for (const stage of ['current', 'new']) {
      await page.reload(); await codeField(page).waitFor();
      check(`A-8 ${stage} restores empty code ${lang}`, await codeField(page).inputValue() === '');
      await codeField(page).fill('123456');
      await page.goto(`${ORIGIN}/account?site=example&lang=fr`); await codeField(page).waitFor();
      check(`A-8 ${stage} language change restores stage without code ${lang}`, await codeField(page).inputValue() === '' && await page.locator('html').getAttribute('lang') === 'fr' && await page.evaluate(() => JSON.parse(sessionStorage.getItem('login.account.example')!).stage) === stage && (await page.locator('main').innerText()).includes('new@example.test'));
      await page.goto(`${ORIGIN}/account?site=example&lang=${lang}`); await codeField(page).waitFor();
      status = 429; await codeField(page).fill('123456'); waitHeader = true; await submit();
      await page.getByRole('status').filter({ hasText: expectedWait }).waitFor();
      check(`A-2 ${stage} throttle restores focus ${lang}`, await codeField(page).evaluate(el => document.activeElement === el));
      status = 400;
      for (const value of ['123456', ' 123456', '123456 ', '123 456', '000123', '123-456', '123–456', '123\t456', '123\u00a0456', '123\u200b456']) {
        const before = calls; await codeField(page).fill(value); await submit(); await page.locator('#code-error').waitFor();
        check(`A-4/A-5 ${stage} paste intact ${lang}`, calls === before + 1 && lastOtp === value.replace(/[ \t\u00a0\u200b\-\u2013]/g, '') && await page.getByRole('alert').count() === 1 && await codeField(page).evaluate((el: HTMLInputElement) => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length));
      }
      for (const value of ['12345', '1234567', '12a456', 'code:123456', '１２３４５６', '123.456', '123456.']) {
        const before = calls; await codeField(page).fill(value); await submit(); await page.locator('#code-error').waitFor();
        check(`A-4/A-5 ${stage} rejects prose/invalid format ${lang}`, calls === before && await codeField(page).getAttribute('aria-invalid') === 'true');
      }
      const stageFailure = stage === 'current' ? text.checkFailed : text.changeFailed;
      await codeField(page).fill('123456'); status = 500; await submit();
      await page.getByRole('status').filter({ hasText: stageFailure }).waitFor();
      check(`A-2 ${stage} server failure retains code ${lang}`, await codeField(page).inputValue() === '123456' && await codeField(page).evaluate(el => document.activeElement === el));
      status = 200; malformed = true; await submit();
      await page.getByRole('status').filter({ hasText: stageFailure }).waitFor();
      check(`A-2 ${stage} malformed reply restores focus ${lang}`, await codeField(page).evaluate(el => document.activeElement === el));
      malformed = false; lost = true; await submit();
      // A-5: a lost change reply is not a plain failure; accountRecovery covers its two sign-ins.
      await page.getByRole('status').filter({ hasText: stage === 'current' ? text.checkFailed : text.lost }).waitFor();
      lost = false;
      if (stage === 'current') check(`A-2 ${stage} lost response retains code and focus ${lang}`, await codeField(page).inputValue() === '123456' && await codeField(page).evaluate(el => document.activeElement === el));
      await page.screenshot({ path: resolve(SHOTS, `log-5-${lang}-${stage}-390.png`) });
      if (stage === 'current') { await submit(); await page.getByRole('status').filter({ hasText: text.sent }).waitFor(); }
    }
    // A-8 expired challenge keeps only the address; another person's record is discarded.
    await page.evaluate(() => { const key = 'login.account.example'; const r = JSON.parse(sessionStorage.getItem(key)!); r.sentAt = Date.now() - 301000; r.expiresAt = r.sentAt + 300000; sessionStorage.setItem(key, JSON.stringify(r)); });
    await page.reload(); await page.locator('#email:enabled').waitFor();
    check(`A-8 expired restore retains address ${lang}`, await page.locator('#email').inputValue() === 'new@example.test');
    await page.evaluate(() => { const key = 'login.account.example'; const r = JSON.parse(sessionStorage.getItem(key)!); r.userId = 'other-user'; sessionStorage.setItem(key, JSON.stringify(r)); });
    await page.reload(); await page.locator('#email:enabled').waitFor();
    check(`A-8 wrong user cleared ${lang}`, await page.locator('#email').inputValue() === '' && await page.evaluate(() => sessionStorage.getItem('login.account.example')) === null);
    await page.locator('#email').fill('new@example.test'); status = 401; await submit();
    await page.waitForURL(`${ORIGIN}/?site=example`);
    check(`A-9 401 clears account context ${lang}`, await page.evaluate(() => sessionStorage.getItem('login.account.example')) === null);
    accessStatus = 403;
    await page.goto(`${ORIGIN}/account?site=example&lang=${lang}`); await page.waitForURL(`${ORIGIN}/?site=example`);
    check(`A-1 forbidden Account access returns to sign-in ${lang}`, await retry.count() === 0);
    await context.close();
  }
}
async function accountStorageBlocked(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    localStorage.setItem('login.session.example', JSON.stringify({ token: 'account-test' }));
    Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } });
  });
  const page = await context.newPage();
  await page.route('**/auth/api/get-session', route => route.fulfill({ json: { session: {}, user: { id: 'account-user', email: 'current@example.test' } } }));
  await page.route('**/account', route => route.fulfill({ json: {} }));
  await page.route('**/auth/security', route => route.fulfill({ json: { email: 'current@example.test', confirmedFor: 0, passkeys: [] } }));
  await page.route('**/auth/connections', route => route.fulfill({ json: [] }));
  await page.route('**/auth/sites', route => route.fulfill({ json: [{ slug: 'example' }] }));
  await page.route('**/auth/api/email-otp/*', route => route.fulfill({ json: { success: true } }));
  await page.goto(`${ORIGIN}/account?site=example&lang=en`); await page.locator('#email:enabled').waitFor();
  await page.locator('#email').fill('new@example.test'); await page.locator('form button').click(); await codeField(page).waitFor();
  await codeField(page).fill('123 456'); await page.locator('form button').click();
  await page.getByRole('status').filter({ hasText: 'If this address' }).waitFor();
  check('A-8 blocked context storage allows both proof stages with one warning', (await page.locator('main').innerText()).split('This browser cannot keep').length === 2);
  await codeField(page).fill('123 456'); await page.locator('form button').click();
  await page.getByRole('status').filter({ hasText: 'All sessions are closed' }).waitFor();
  check('A-5 blocked record removal still shows completion', await page.locator('form').count() === 0);
  check('A-5 completion offers sign-in with the new address, not the editor', await page.getByRole('button', { name: accountCopy.en.signInNew, exact: true }).count() === 1
    && await page.locator('main a[href="/example/"]').count() === 0);
  await context.close();
}
// LOG-15: A-6 stage actions, A-7 deadline and A-5 lost change in the browser; unit tests cover all 3 locales.
async function accountRecovery(browser: Browser) {
  for (const lang of ['en'] as const) {
    const common = copy[lang], text = accountCopy[lang];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    // Seed the session once per tab, so A-5 can show that it is removed.
    await context.addInitScript(() => {
      if (sessionStorage.getItem('seeded')) return;
      localStorage.setItem('login.session.example', JSON.stringify({ token: 'account-test' })); sessionStorage.setItem('seeded', '1');
    });
    const page = await context.newPage();
    await page.clock.install();
    const requests: string[] = [];
    let status = 200, lost = false, hold: Promise<void> | undefined;
    await page.route('**/auth/api/get-session', route => route.fulfill({ json: { session: {}, user: { id: 'account-user', email: 'current@example.test' } } }));
    await page.route('**/account', route => route.request().headers().authorization ? route.fulfill({ json: {} }) : route.continue());
    await page.route('**/auth/security', route => route.fulfill({ json: { email: 'current@example.test', confirmedFor: 0, passkeys: [] } }));
    await page.route('**/auth/connections', route => route.fulfill({ json: [] }));
    await page.route('**/auth/sites', route => route.fulfill({ json: [{ slug: 'example' }] }));
    await page.route('**/auth/api/email-otp/*', async route => {
      requests.push(route.request().url().split('/').pop()!);
      await hold;
      if (lost) return route.abort();
      return route.fulfill({ status, json: { success: true } });
    });
    const submit = page.locator('#account-submit'), email = page.locator('#email');
    const resend = page.getByRole('button', { name: common.resend, exact: true });
    const again = page.getByRole('button', { name: text.startAgain, exact: true });
    const statusText = (value: string) => page.getByRole('status').filter({ hasText: value }).waitFor();
    const record = () => page.evaluate(() => sessionStorage.getItem('login.account.example') || '');
    const focused = (target: Locator) => target.evaluate(el => el === document.activeElement);
    const toCurrent = async () => { await email.fill('new@example.test'); await submit.click(); await codeField(page).waitFor(); };
    const toNew = async () => { await toCurrent(); await codeField(page).fill('123456'); await submit.click(); await statusText(text.sent); };
    await page.goto(`${ORIGIN}/account?site=example&lang=${lang}`); await page.locator('#email:enabled').waitFor();
    check(`A-6 no stage actions before a code is sent ${lang}`, await resend.count() === 0 && await again.count() === 0);
    await toCurrent();
    // A2: Request another code repeats A1's request and stays on A2.
    await codeField(page).fill('123456');
    const first = JSON.parse(await record()), sentBefore = requests.length;
    await page.clock.fastForward(1000);
    let release!: () => void; hold = new Promise(resolve => { release = resolve; });
    await resend.click(); await page.getByRole('button', { name: common.requesting, exact: true }).waitFor();
    check(`A-6 A2 resend is busy and named ${lang}`, await submit.isDisabled());
    release(); hold = undefined; await statusText(text.sentCurrent);
    const resent = JSON.parse(await record());
    check(`A-6 A2 resend repeats A1's request ${lang}`, requests.length === sentBefore + 1 && requests.at(-1) === 'send-verification-otp');
    check(`A-6 A2 resend stays on A2 with a new deadline, clears digits and focuses the field ${lang}`, await codeField(page).inputValue() === '' && await focused(codeField(page)) && resent.stage === 'current' && resent.newEmail === 'new@example.test' && resent.sentAt >= first.sentAt + 1000);
    for (const [code, failure] of [[500, text.sendFailed], [429, common.rate]] as const) {
      status = code; await codeField(page).fill('654321'); const before = await record();
      await resend.click(); await statusText(failure);
      check(`A-6 A2 failed resend (${code}) keeps digits and record ${lang}`, await codeField(page).inputValue() === '654321' && await record() === before && await focused(resend));
    }
    status = 200;
    const sent = requests.length; await again.click(); await page.locator('#email:enabled').waitFor();
    check(`A-6 A2 Start again returns to A1 with the address ${lang}`, await email.inputValue() === 'new@example.test' && await focused(email) && JSON.parse(await record()).stage === 'address' && requests.length === sent);
    // A3: no code can be sent alone, so every way back leads to A1 with a note.
    for (const [name, action] of [['Request another code', resend], ['Start again', again]] as const) {
      await toNew(); const before = requests.length;
      await action.click(); await page.locator('#email:enabled').waitFor();
      check(`A-6 A3 ${name} returns to A1 with a note ${lang}`, await email.inputValue() === 'new@example.test' && await focused(email) && JSON.parse(await record()).stage === 'address' && requests.length === before && (await page.locator('.message').innerText()) === text.again);
    }
    // A-7: at the deadline the stage, digits and recovery stay; only the check is disabled.
    await toCurrent(); await codeField(page).fill('123456'); await submit.focus();
    await page.clock.fastForward(299000);
    check(`A-7 A2 nothing expires before the deadline ${lang}`, await submit.isEnabled() && await page.locator('#code-error').count() === 0);
    await page.clock.fastForward(1250);
    await page.locator('#code-error').filter({ hasText: common.expired }).waitFor();
    check(`A-7 A2 deadline keeps digits, disables the check and moves focus ${lang}`, await codeField(page).inputValue() === '123456' && await submit.isDisabled() && await focused(resend) && await codeField(page).getAttribute('aria-describedby') === 'code-error' && await page.getByRole('alert').count() === 1);
    await resend.click(); await statusText(text.sentCurrent);
    check(`A-7 A2 another code leaves the expired state ${lang}`, await submit.isEnabled() && await page.locator('#code-error').count() === 0 && await codeField(page).inputValue() === '');
    await codeField(page).fill('123456'); await submit.click(); await statusText(text.sent); await codeField(page).fill('123456');
    await page.clock.fastForward(300250);
    await page.locator('#code-error').filter({ hasText: common.expired }).waitFor();
    check(`A-7 A3 deadline keeps the field focused ${lang}`, await focused(codeField(page)) && await submit.isDisabled() && await codeField(page).inputValue() === '123456');
    await resend.click(); await page.locator('#email:enabled').waitFor();
    check(`A-7 A3 expired recovery returns to A1 with a note ${lang}`, (await page.locator('.message').innerText()) === text.again);
    // A-5: a lost change reply may hide a completed change.
    await toNew(); lost = true; await codeField(page).fill('123456'); await submit.click(); await statusText(text.lost);
    const signInNew = page.getByRole('button', { name: text.signInNew, exact: true });
    check(`A-5 lost change offers both sign-ins ${lang}`, await focused(signInNew) && await page.getByRole('button', { name: text.signInCurrent, exact: true }).count() === 1 && await page.locator('form').count() === 0);
    await page.clock.fastForward(300250);
    check(`A-5 the deadline keeps the lost-reply message ${lang}`, (await page.locator('.message').innerText()) === text.lost && await page.locator('#code-error').count() === 0);
    lost = false; await signInNew.click(); await page.waitForURL(`${ORIGIN}/?site=example`);
    check(`A-5 sign-in clears the Account record and the old session ${lang}`, await record() === '' && await page.evaluate(() => localStorage.getItem('login.session.example')) === null);
    await context.close();
  }
}
async function accountFlow(page: Page) {
  await page.goto(`${ORIGIN}/account?lang=en`);
  await page.waitForURL(`${ORIGIN}/?account=1&lang=en`);
  check('Account without a site returns to standalone Account sign-in', true);
  await page.goto(`${ORIGIN}/account?site=example&lang=en`); await page.locator('#email').fill('changed@example.test');
  await page.locator('form button[type="submit"]').click(); await codeField(page).waitFor();
  await setPendingCode(OWNER, CODE, 'email-verification');
  await codeField(page).fill(CODE); await page.locator('form button[type="submit"]').click();
  await page.getByText('If this address can be used', { exact: false }).waitFor();
  await setPendingCode('e2e-owner:changed@example.test', CODE, 'change-email');
  await codeField(page).fill(CODE); await page.locator('form button[type="submit"]').click();
  await page.getByText('All sessions are closed', { exact: false }).waitFor();
  check('A-5 completion clears account and site records', await page.evaluate(() => sessionStorage.getItem('login.account.example') === null && localStorage.getItem('login.session.example') === null));
  check('email change deletes every session', (await sql('SELECT count(*) AS remaining FROM session WHERE userId=\'e2e-owner\'')).includes('"remaining": 0'));
  await requestCode(page, '?site=example&lang=en', 'changed@example.test');
  await codeField(page).fill(CODE); await page.locator('form button[type="submit"]').click();
  await page.waitForURL(`${ORIGIN}/example/`);
}
async function expiresInBrowser(page: Page) {
  await page.goto(`${ORIGIN}/example/people?lang=en`); await page.locator('#email').fill('expired@example.test');
  await page.locator('form button[type="submit"]').click(); await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByText('Pending', { exact: true }).waitFor();
  await sql("UPDATE membership SET invited_at=datetime('now','-8 days') WHERE user_id IN (SELECT id FROM user WHERE email='expired@example.test')");
  const stranger = await (await page.context().browser()!.newContext()).newPage();
  await requestCode(stranger, '?site=example&lang=en', 'expired@example.test');
  await codeField(stranger).fill(CODE); await stranger.locator('form button[type="submit"]').click();
  await stranger.locator('#code-error').filter({ hasText: /That code did not work/i }).waitFor();
  await stranger.context().close();
}

async function themeAtSendTime(page: Page) {
  for (const system of ['light','dark'] as const) {
    await page.emulateMedia({ colorScheme: system, reducedMotion: 'no-preference' });
    await page.goto(ORIGIN); await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.reload(); await page.locator('#email').waitFor();
    await page.route('**/auth/api/email-otp/send-verification-otp', async route => {
      const current = await page.evaluate(() => document.documentElement.dataset.theme);
      check('send header agrees with page theme',route.request().headers()['x-login-theme'] === current);
      await route.fulfill({json:{success:true}});
    });
    check('system theme adopted',await page.locator('html').getAttribute('data-theme') === system);
    await page.locator('#email').fill(OWNER); await page.locator('form button[type="submit"]').click(); await codeField(page).waitFor();
    await page.locator('[data-slot="theme-toggle"]').click();
    await page.locator('.step-actions button').first().click();
    await page.waitForFunction(() => !(document.querySelector('.step-actions button') as HTMLButtonElement)?.disabled);
    check('theme toggle changes actual theme',await page.locator('html').getAttribute('data-theme') !== system);
    await page.unroute('**/auth/api/email-otp/send-verification-otp');
  }
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
}
async function legalNavigation(page: Page) {
  for (const lang of ['fr', 'en', 'es']) {
    await page.goto(`${ORIGIN}/?lang=${lang}`); await page.locator('#email').waitFor();
    check('the sign-in form carries no consent line', await page.locator('.legal-consent').count() === 0);
    for (const path of ['privacy', 'terms']) {
      await page.locator(`[data-testid="footer"] a[href="/legal/${path}?lang=${lang}"]`).click();
      await page.getByTestId('legal-body').waitFor();
      check('signed-out legal page '+path+' '+lang, new URL(page.url()).pathname === '/legal/'+path && await page.locator('html').getAttribute('lang') === lang);
      check('legal pages allow indexing', await page.locator('meta[name="robots"]').count() === 0);
      await page.goto(`${ORIGIN}/?lang=${lang}`); await page.locator('#email').waitFor();
    }
  }
  const response = await page.goto(`${ORIGIN}/nope/`);
  await page.locator('[data-slot="error-page"]').waitFor(); check('branded 404 status',response?.status() === 404);
  const json = await fetch(`${ORIGIN}/nope/`, { headers: { Accept: 'application/json' } });
  check('non-HTML 404 remains JSON',json.status === 404 && (await json.json() as {message:string}).message === 'Not found');
}
const captures: string[] = [];
async function capture(page: Page, name: string) {
  if (await page.locator('.login-chrome').count()) await log11Chrome(page, name, check);
  await log11Error(page, name, check);
  if (await page.locator('.login-chrome').count()) await log11Links(page, name, check);
  await log10Motion(page, name, check);
  check('no horizontal scroll: ' + name, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  // LOG-1: presentation of S-3/S-4 and A-3/A-4/A-5 fields; their validation and proofs stay unchanged.
  const inputs = await page.locator('main input:visible').evaluateAll(nodes => nodes.map(node => {
    const input = node as HTMLInputElement;
    return { id: input.id, size: parseFloat(getComputedStyle(input).fontSize), name: input.name, autocomplete: input.autocomplete,
      capitalization: input.getAttribute('autocapitalize'), correction: input.getAttribute('autocorrect'), spelling: input.spellcheck };
  }));
  for (const input of inputs) {
    check('input text 16 to 17 px: ' + name + ' ' + input.id, input.size >= 16 && input.size <= 17, String(input.size));
    const path = new URL(page.url()).pathname;
    // The sign-in email field also offers saved passkeys (P-2); Account's field is a plain address.
    const purpose = input.id === 'code' || input.id === 'security-code' ? 'one-time-code' : path.endsWith('/people') ? 'off' : path === '/' || path === '/auth/popup' ? 'email webauthn' : 'email';
    check('native field purpose: ' + name + ' ' + input.id, input.name === input.id && input.autocomplete === purpose);
    if (input.id === 'email') check('email editing stays literal: ' + name,
      input.capitalization === 'none' && input.correction === 'off' && !input.spelling);
  }
  await checkContrast(page, name, check);
  const file = name + '.png'; await page.screenshot({ path: resolve(SHOTS, file), fullPage: true }); captures.push(file);
}
async function visualMatrix(page: Page) {

  await sql("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('pending','Pending','pending@example.test',1,datetime('now'),datetime('now')); INSERT INTO membership (site_slug,user_id,role,invited_at) VALUES ('example','pending','employee',datetime('now'))");
  for (const lang of ['fr', 'en', 'es']) for (const theme of ['light','dark'] as const) for (const width of [390,1280]) {
    const context = await page.context().browser()!.newContext({ viewport: { width, height: width === 390 ? 844 : 800 }, colorScheme: theme });
    const view = await context.newPage(); const prefix = `${lang}-${theme}-${width}`;
    view.on('console', message => { if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) throw Error(message.text()); });
    view.on('request', request => {
      if (request.method() === 'POST' && /send-verification-otp|request-email-change/.test(request.url())) {
        void view.evaluate(() => document.documentElement.dataset.theme).then(current => check('code request theme '+prefix, request.headers()['x-login-theme'] === current));
      }
    });
    await view.goto(`${ORIGIN}/?lang=${lang}`); await view.locator('#email').waitFor();
    const form = await view.locator('form').boundingBox(); check('form reachable without scrolling: '+prefix, !!form && form.y+form.height <= (width === 390 ? 844 : 800));
    await view.keyboard.press('Tab');
    await log10Chrome(view, lang as 'fr' | 'en' | 'es', check);
    await log10Focus(view, view.locator('form button[type=submit]'), prefix+'-email', check);
    await capture(view, prefix+'-signin');
    for (const path of ['legal/privacy', 'legal/terms', 'nope/']) { await view.goto(`${ORIGIN}/${path}?lang=${lang}`); await view.locator('.login-chrome h1').waitFor(); await capture(view,prefix+'-'+path.replace('/','')); }
    await view.goto(`${ORIGIN}/?lang=${lang}`); await view.locator('#email').waitFor();
    await view.locator('#email').fill('pending@example.test'); await view.locator('form button[type="submit"]').click(); await codeField(view).waitFor();
    await log10Focus(view, view.locator('form button[type=submit]'), prefix+'-code', check);
    await capture(view, prefix+'-code');
    const stored = await page.evaluate(() => localStorage.getItem('login.session.example'));
    await view.evaluate(value => { if(value) localStorage.setItem('login.session.example',value); },stored);
    await view.goto(`${ORIGIN}/?site=example&switch=1&lang=${lang}`); await view.locator('.sites').waitFor(); await capture(view,prefix+'-chooser');
    await view.goto(`${ORIGIN}/example/people?lang=${lang}`); await view.locator('#email:enabled').waitFor();
    await log10Focus(view, view.locator('form button[type=submit]'), prefix+'-people', check);
    await capture(view,prefix+'-people');
    check('no construction props on People: '+prefix, await view.locator('.construction-ground').count() === 0);
    await view.locator('#email').fill('doublecheck@example.test'); await view.locator('form button[type="submit"]').click();
    await capture(view,prefix+'-doublecheck');
    await peopleStates(view, prefix, lang);
    await view.goto(`${ORIGIN}/account?site=example&lang=${lang}`); await view.locator('#email:enabled').waitFor(); await capture(view,prefix+'-account1');
    await view.locator('#email').fill('visual@example.test'); await view.locator('form button[type="submit"]').click(); await codeField(view).waitFor(); await capture(view,prefix+'-account2');
    await setPendingCode('changed@example.test',CODE,'email-verification');
    await view.locator('#code').fill(CODE); await view.locator('form button[type="submit"]').click();
    await view.getByText(/^3 \/ 3/).waitFor();
    await capture(view,prefix+'-account3');
    await editorStates(view, prefix, lang);
    await context.close();
    await sql('DELETE FROM code_budget; DELETE FROM rateLimit');
  }
}
async function peopleStates(view: Page, prefix: string, lang: string) {
  const url = `${ORIGIN}/example/people?lang=${lang}`;
  await view.route('**/example/people/members', route => route.fulfill({ json: [] }));
  await view.goto(url); await view.locator('#email:enabled').waitFor(); await capture(view,prefix+'-people-empty');
  await view.unroute('**/example/people/members');
  await view.route('**/example/people/members', route => route.fulfill({ status: 403, json: { message: 'Not allowed' } }));
  await view.goto(url); await view.locator('[data-slot="error-page"]').waitFor(); await capture(view,prefix+'-people-refused');
  await view.unroute('**/example/people/members');
  await view.route('**/example/people/members', route => route.fulfill({ status: 502, json: {} }));
  await view.goto(url); await view.locator('[data-slot="error-page"]').waitFor(); await capture(view,prefix+'-people-unavailable');
  await view.unroute('**/example/people/members');
}
async function editorStates(view: Page, prefix: string, lang: string) {
  await view.evaluate(language => localStorage.setItem('login.language', language), lang);
  let releaseScript!: () => void;
  const scriptGate = new Promise<void>(resolve => { releaseScript = resolve; });
  await view.route('**/editor/sveltia-cms.js', async route => { await scriptGate; await route.abort(); });
  try {
    await view.goto(`${ORIGIN}/example/`, { waitUntil: 'domcontentloaded' });
    await view.locator('#editor-start').waitFor();
    await capture(view, prefix + '-editor-loading');
    releaseScript();
    await view.locator('#editor-start button').waitFor();
    await capture(view, prefix + '-editor-error');
  } finally {
    releaseScript();
    await view.unroute('**/editor/sveltia-cms.js');
  }
}
async function emailSamples(browser: Browser) {
  for (const theme of ['light', 'dark'] as const) for (const width of [390, 1280]) {
    const context = await browser.newContext({ colorScheme: theme, viewport: { width, height: width === 390 ? 844 : 800 } });
    try {
      const view = await context.newPage();
      for (const lang of ['fr', 'en', 'es'] as const) {
        const emails = { code: passcodeEmail('482915', lang, theme), welcome: welcomeEmail('Example', 'example', lang), owner: ownerNoticeEmail('person@example.test', 'Example', 'example'), changed: emailChangedEmail(lang) };
        for (const [name, email] of Object.entries(emails)) {
          const file = resolve(SHOTS, `${name}-${lang}-${theme}-${width}.html`); writeFileSync(file, email.html);
          await view.goto('file:///' + file.replaceAll('\\', '/')); await capture(view, `email-${name}-${lang}-${theme}-${width}`);
        }
      }
    } finally { await context.close(); }
  }
}

/** Served as login.yesid.dev, each page load sends exactly one reduced pageview to the relay and nothing to plausible.io. */
async function analyticsCounting(browser: Browser) {
  // Chrome treats the rerouted host as another origin, so 'self' would refuse the page's own files; the CSP has its own unit test.
  const context = await browser.newContext({ bypassCSP: true, colorScheme: 'dark' });
  const page = await context.newPage();
  const host = `http://login.yesid.dev:${PORT}`;
  const events: { n: string; u: string; d: string; p?: Record<string, string> }[] = [], direct: string[] = [];
  await page.route('https://plausible.io/**', route => { direct.push(route.request().url()); return route.abort(); });
  await page.route(`${host}/**`, route => route.continue({ url: route.request().url().replace(host, ORIGIN) }));
  await page.route(`${host}/relay/e`, route => { events.push(route.request().postDataJSON()); return route.fulfill({ status: 202, body: '' }); });
  // The tracker stays silent in automated browsers unless told otherwise.
  await page.addInitScript(() => { Reflect.set(window, '__plausible', true); });
  const pageviews = () => events.filter(event => event.n === 'pageview');
  const visits: [string, string, string][] = [
    ['/?lang=fr', '/', 'fr'],
    ['/legal/privacy?lang=en&utm_source=e2e#top', '/legal/privacy?utm_source=e2e', 'en'],
    ['/someone@example.test', '/404', 'en'],
  ];
  for (const [index, [path, expected, expectedLocale]] of visits.entries()) {
    await page.goto(host + path); await page.locator('#app footer, [data-testid="footer"]').first().waitFor();
    for (let wait = 0; wait < 100 && pageviews().length <= index; wait += 1) await page.waitForTimeout(50);
    await page.waitForTimeout(200);
    check(`one pageview for ${path}`, pageviews().length === index + 1, JSON.stringify(pageviews()));
    check(`the pageview for ${path} is reduced`, pageviews()[index].u === host + expected && pageviews()[index].d === 'login.yesid.dev', pageviews()[index].u);
    check(`the pageview for ${path} carries locale and theme`, pageviews()[index].p?.locale === expectedLocale && pageviews()[index].p?.theme === 'dark', JSON.stringify(pageviews()[index].p));
  }
  const themeSwitches = () => events.filter(event => event.n === 'theme_switch');
  check('initial page loads do not send theme_switch', themeSwitches().length === 0, JSON.stringify(themeSwitches()));
  await page.getByTestId('theme-toggle').first().click();
  for (let wait = 0; wait < 100 && themeSwitches().length === 0; wait += 1) await page.waitForTimeout(50);
  check('toggling theme sends one theme_switch event', themeSwitches().length === 1 && themeSwitches()[0].p?.theme === 'light' && themeSwitches()[0].p?.locale === 'en', JSON.stringify(themeSwitches()));
  check('nothing goes straight to plausible.io', direct.length === 0, direct.join(' '));
  await context.close();
}

let browserLaunch: ReturnType<typeof startLocalBrowser> | undefined;
let localBrowser: Awaited<ReturnType<typeof startLocalBrowser>> | undefined;
let closing: Promise<void> | undefined;
const closeResources = () => closing ??= closeResourceSet({
  browser: () => timed('cleanup browser', async () => localBrowser ? localBrowser.dispose() : cleanup([() => cleanupStarted(browserLaunch, launched => launched.dispose())])),
  worker: owned => timed('cleanup Worker', () => closeWorkerProcesses(async () => worker ? worker.dispose() : cleanupStarted(workerStart, started => started.dispose()), owned))
});
async function stopRun(reason: string, exitCode: number) {
  clearTimeout(watchdog);
  console.error(reason);
  try { await closeResources(); }
  catch (error) { console.error(error); }
  finally { process.exit(exitCode); }
}
const watchdog = setTimeout(() => {
  void stopRun(`E2E stopped after ${RUN_LIMIT_MS / 60_000} minutes. Last check passed: ${lastPassed}`, 1);
}, RUN_LIMIT_MS);
const interrupt = () => { void stopRun('E2E interrupted by SIGINT', 130); };
const terminate = () => { void stopRun('E2E interrupted by SIGTERM', 143); };
process.once('SIGINT', interrupt);
process.once('SIGTERM', terminate);
const forwardedSignal = (message: unknown) => {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'e2e-signal' || !('signal' in message)) return;
  if (message.signal === 'SIGINT') interrupt();
  if (message.signal === 'SIGTERM') terminate();
};
process.on('message', forwardedSignal);
warmProcessInventory();
let scenarioFailed = false;
let scenarioFailure: unknown;
try {
  await timed('prepare', prepare);
  localBrowser = await (browserLaunch = startLocalBrowser());
  const launched = localBrowser.browser;
  const finishMotionChecks = watchMotion(launched, check);
  const page = await (await launched.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' })).newPage();
  const problems: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) problems.push(message.text()); });
  page.on('pageerror', (error) => { if (!cancelledTransition(error)) problems.push(error.message); });
  const scenarios = {
    brandLayouts: () => brandLayouts(launched, ORIGIN, SHOTS, check),
    log11Acceptance: () => log11Acceptance(launched, ORIGIN, check),
    log10Preferences: () => log10Preferences(launched, ORIGIN, check),
    sitesHandoff: () => sitesHandoff(launched, ORIGIN, check),
    editorLoading: () => editorLoading(launched, ORIGIN, check),
    forgivingCodeEntry: () => forgivingCodeEntry(launched),
    pendingStorageRecovery: () => pendingStorageRecovery(launched),
    accountCorrectness: () => accountCorrectness(launched),
    accountStorageBlocked: () => accountStorageBlocked(launched),
    accountRecovery: () => accountRecovery(launched),
    startupRecovery: () => startupRecovery(launched),
    startupEffectAndIsolation: () => startupEffectAndIsolation(launched),
    legalInitialFragment: () => legalInitialFragment(page),
    legalWithoutJavaScript: () => legalWithoutJavaScript(launched),
    legalLanguageHash: () => legalLanguageHash(page),
    analyticsCounting: () => analyticsCounting(launched),
    themeAtSendTime: () => themeAtSendTime(page),
    legalNavigation: () => legalNavigation(page),
    accountNavigation: () => accountNavigation(launched, sql, requestCode, CODE, ORIGIN, SHOTS, check),
    signsInWithARealCode: () => signsInWithARealCode(page),
    refusesAWrongCode: () => refusesAWrongCode(page),
    keepsItsPlaceWhenLanguageChanges: () => keepsItsPlaceWhenLanguageChanges(page),
    navbarIsWhole: () => navbarIsWhole(page),
    invitationFlow: () => invitationFlow(page),
    peopleCorrectness: () => peopleCorrectness(page),
    expiresInBrowser: () => expiresInBrowser(page),
    accountFlow: () => accountFlow(page),
    visualMatrix: () => visualMatrix(page),
    emailSamples: () => emailSamples(launched),
    passkeyJourney: () => passkeyJourney(launched, sql, requestCode, setPendingCode, CODE, ORIGIN, SHOTS, check),
    twoStepJourney: () => twoStepJourney(launched, sql, requestCode, setPendingCode, CODE, ORIGIN, SHOTS, check),
    mcpConsentJourney: () => mcpConsentJourney(launched, sql, setPendingCode, CODE, ORIGIN, SHOTS, check),
  } satisfies Record<ScenarioName, () => Promise<void>>;
  assertShardAssignment(Object.keys(scenarios), SHARDS);
  for (const name of SHARDS[shard - 1]) {
    await timed(name, scenarios[name]);
  }
  if (captures.length > 0) {
    writeFileSync(resolve(SHOTS, 'index.md'), '# Local polish and legal checks\n\n' + captures.map(file => `- [${file}](${file})`).join('\n'));
  }
  check('no script errors or security policy violations on the sign-in pages', problems.length === 0, problems.slice(0, 3).join(' | ').slice(0, 400));
  finishMotionChecks();
  console.info(`All passed. Screenshots: ${SHOTS}`);
} catch (error) {
  scenarioFailed = true;
  scenarioFailure = error;
  throw error;
} finally {
  console.info(`timing - total: ${Math.round(performance.now() - started)} ms; commands: ${commandCount}, ${Math.round(commandMs)} ms`);
  try { await closeResources(); }
  catch (error) {
    if (scenarioFailed) throw new AggregateError([scenarioFailure, error], 'Browser checks and resource cleanup failed');
    throw error;
  }
  finally {
    clearTimeout(watchdog);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    process.off('message', forwardedSignal);
    if (process.connected) process.disconnect?.();
  }
}
// Every owned process is verified gone. A browser closed by force can still leave Playwright's own handles pending for
// many seconds, so leave now instead of waiting for them.
process.stdout.write('', () => process.exit(0));
