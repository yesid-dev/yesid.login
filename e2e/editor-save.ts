import { resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { cancelledTransition, type Check } from './checks.ts';
import { REPOSITORY } from './github.ts';

type Sql = (command: string) => Promise<string>;
type SetPendingCode = (email: string, code?: string, type?: string) => Promise<void>;

const EMAIL = 'e2e-saves@example.test';
const [OWNER, REPO] = REPOSITORY.split('/');

/**
 * The pinned Sveltia against the real relay: it opens a Site, translates a field, saves every language in one commit
 * and shows the file's history, with every request held to the closed lists. `e2e/github.ts` stands in for GitHub.
 * This is what proves an upgrade of Sveltia: one refused request fails the run.
 */
export async function editorSave(browser: Browser, sql: Sql, setPendingCode: SetPendingCode, code: string, origin: string, shots: string, check: Check) {
  const now = new Date().toISOString();
  await sql(`INSERT INTO site(slug,owner,repo,branch,label,installation_id) VALUES ('saves','${OWNER}','${REPO}','main','Saves','saves');
INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('saves-owner','Saves fixture','${EMAIL}',1,'${now}','${now}');
INSERT INTO membership(site_slug,user_id,role) VALUES ('saves','saves-owner','owner'); DELETE FROM rateLimit;`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const problems: string[] = [], refused: string[] = [];
  const until = async (done: () => Promise<boolean>) => { for (let tries = 0; tries < 100 && !await done(); tries += 1) await new Promise(resolve => setTimeout(resolve, 100)); };
  try {
    const page = await context.newPage();
    page.on('console', message => { if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) problems.push(message.text()); });
    page.on('pageerror', error => { if (!cancelledTransition(error)) problems.push(error.message); });
    page.on('response', response => { if (response.url().startsWith(`${origin}/saves/`) && response.status() >= 400) refused.push(`${response.status()} ${response.url().slice(origin.length)} ${response.request().postData()?.slice(0, 900) ?? ''}`); });
    await context.route(url => url.origin !== origin, route => route.abort());

    await page.goto(`${origin}/?site=saves&lang=en`);
    await page.locator('#email').fill(EMAIL);
    await page.locator('form button[type="submit"]').click();
    await page.locator('#code').waitFor();
    await setPendingCode(EMAIL, code);
    await page.locator('#code').fill(code);
    await page.locator('form button[type="submit"]').click();
    await page.getByText('Home', { exact: true }).first().waitFor();
    check('Editor: the Site opens and lists its entry', page.url().startsWith(`${origin}/saves/`));

    await page.evaluate(() => { location.hash = '#/collections/pages/entries/home'; });
    const title = page.getByRole('textbox').first();
    await title.waitFor();
    check('Editor: the entry holds the file the repository has', await title.inputValue() === 'Bonjour');
    check('Editor: the AI Assistant stays off', await page.getByRole('radio', { name: 'AI Assistant' }).count() === 0 && await page.getByRole('radio', { name: 'History' }).count() === 1);

    await page.getByRole('button', { name: /^Translate from/ }).last().click();
    await until(async () => await title.inputValue() === 'Hello (translated)');
    check('Editor: Translate goes through this Worker', await title.inputValue() === 'Hello (translated)');

    const saved = page.waitForResponse(response => response.url() === `${origin}/saves/api/graphql` && (response.request().postData() ?? '').includes('createCommitOnBranch'));
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const reply = await (await saved).json() as { data?: { createCommitOnBranch?: { commit?: { oid?: string } } } };
    const oid = reply.data?.createCommitOnBranch?.commit?.oid ?? 'none';
    // The Worker answers first and writes its log after.
    let log = '';
    await until(async () => (log = await sql("SELECT editor_id, paths, commit_oid FROM edit_log WHERE site_slug='saves'")).includes(oid));
    check('Editor: a save is one commit, logged to its Member', log.includes(oid) && log.includes('saves-owner') && log.includes('home.fr.json') && log.split('commit_oid').length === 2, log);
    // The Editor goes back to the list by itself once a save is done.
    await page.waitForURL(url => url.hash === '#/collections/pages');

    await page.evaluate(() => { location.hash = '#/collections/pages/entries/home'; });
    await page.getByRole('radio', { name: 'History' }).click();
    const entries = page.locator('.commits [role="listitem"]');
    await entries.nth(1).waitFor();
    check('Editor: History lists the save and what came before', await entries.count() === 2);
    await until(async () => await page.locator('.commits [aria-haspopup]').count() === 0);
    // What a screen reader sends, which no style can stop.
    await entries.first().locator('button').dispatchEvent('click');
    await page.waitForTimeout(500);
    check('Editor: a History entry is a disabled button that opens nothing', await entries.locator('button[aria-disabled="true"][tabindex="-1"]').count() === 2 && await page.getByRole('dialog').count() === 0);
    await page.screenshot({ path: resolve(shots, 'editor-save-1280.png') });
    check('Editor: no service worker keeps signed-in pages', await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length) === 0);
    check('Editor: the relay refused nothing the Editor asked', refused.length === 0, refused.join(' | '));
    check('Editor: no script errors or security policy violations', problems.length === 0, problems.slice(0, 2).join(' | '));
  } catch (error) {
    // A step that never finishes is usually a request the relay refused: name it.
    throw refused.length ? new Error(`The relay refused ${refused.join(' | ')}`, { cause: error }) : error;
  } finally {
    await context.close();
    await sql("DELETE FROM session WHERE userId='saves-owner'; DELETE FROM membership WHERE user_id='saves-owner'; DELETE FROM edit_log WHERE site_slug='saves'; DELETE FROM code_budget; DELETE FROM user WHERE id='saves-owner'; DELETE FROM site WHERE slug='saves';");
  }
}
