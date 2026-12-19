import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import type { Check } from './checks.ts';
import { connectionsCopy, consentCopy } from '../login/oauth/copy.ts';

type Sql = (command: string) => Promise<string>;
type SetPendingCode = (email: string, code?: string, type?: string) => Promise<void>;

const EMAIL = 'e2e-mcp@example.test';
const REDIRECT = 'https://app.example.test/callback';
const base64Url = (bytes: Buffer) => bytes.toString('base64url');

/**
 * The Remote MCP consent in a real browser: an AI app's authorization request sends a signed-out Member through
 * sign-in and back to the consent screen, Allow returns a code to the app, the code becomes a token that works on the
 * Site's MCP endpoint, and disconnecting it on Account ends that token at once.
 */
export async function mcpConsentJourney(browser: Browser, sql: Sql, setPendingCode: SetPendingCode, code: string, origin: string, shots: string, check: Check) {
  const now = new Date().toISOString();
  await sql(`INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('mcp-owner','MCP fixture','${EMAIL}',1,'${now}','${now}');
INSERT INTO membership(site_slug,user_id,role) VALUES ('example','mcp-owner','owner'); DELETE FROM rateLimit;`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const problems: string[] = [];
  try {
    const registered = await (await fetch(origin + '/oauth/register', { method: 'POST', body: JSON.stringify({ client_name: 'E2E App', redirect_uris: [REDIRECT] }) })).json() as { client_id: string };
    const verifier = base64Url(randomBytes(32)), challenge = base64Url(createHash('sha256').update(verifier).digest());
    const resource = origin + '/example/mcp';
    const query = new URLSearchParams({ response_type: 'code', client_id: registered.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope: 'content:read content:write', state: 'e2e', resource });
    const page = await context.newPage();
    page.on('console', message => { if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) problems.push(message.text()); });
    // The design system's view transitions report this harmlessly when a page navigates during one.
    page.on('pageerror', error => { if (error.message !== 'Transition was skipped') problems.push(error.message); });
    await page.route('https://app.example.test/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'connected' }));

    await page.goto(`${origin}/oauth/authorize?${query}&lang=en`);
    await page.waitForURL(`${origin}/?site=example`);
    await page.locator('#email').fill(EMAIL);
    await page.locator('form button[type="submit"]').click();
    await page.locator('#code').waitFor();
    await setPendingCode(EMAIL, code);
    await page.locator('#code').fill(code);
    await page.locator('form button[type="submit"]').click();
    const text = consentCopy.en;
    await page.getByRole('heading', { name: text.title, exact: true }).waitFor();
    await page.getByRole('button', { name: text.allow, exact: true }).waitFor();
    check('MCP: sign-in returns to the same consent request', page.url().startsWith(origin + '/oauth/authorize?') && new URL(page.url()).searchParams.get('resource') === resource);
    check('MCP: consent names the app, its host and the Site', await page.getByText(text.lead.replace('{app}', 'E2E App').replace('{site}', 'Example'), { exact: true }).isVisible()
      && await page.getByText(text.host.replace('{host}', 'app.example.test'), { exact: true }).isVisible());
    const writeSwitch = page.getByRole('switch', { name: text.writeLabel });
    check('MCP: changing content is an unchecked choice', await writeSwitch.getAttribute('aria-checked') === 'false');
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: resolve(shots, `mcp-consent-${width}.png`), fullPage: true });
    }
    await writeSwitch.click();
    await page.getByRole('button', { name: text.allow, exact: true }).click();
    await page.waitForURL(url => url.href.startsWith(REDIRECT));
    const returned = new URL(page.url()).searchParams;
    check('MCP: Allow returns a code with the state and issuer', !!returned.get('code') && returned.get('state') === 'e2e' && returned.get('iss') === origin);

    const tokens = await (await fetch(origin + '/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
      grant_type: 'authorization_code', code: returned.get('code')!, client_id: registered.client_id, redirect_uri: REDIRECT, code_verifier: verifier, resource
    }) })).json() as { access_token: string; scope: string };
    check('MCP: the code becomes a token with the chosen scopes', tokens.scope === 'content:read content:write');
    const listTools = () => fetch(resource, { method: 'POST', headers: { Authorization: 'Bearer ' + tokens.access_token, 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
    const listed = await (await listTools()).json() as { result: { tools: { name: string }[] } };
    check('MCP: the token lists the write tool on its Site', listed.result.tools.some(tool => tool.name === 'update_content'));

    const connections = connectionsCopy.en;
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${origin}/example/settings?lang=en`);
    await page.getByRole('heading', { name: connections.heading, exact: true }).waitFor();
    await page.getByText('E2E App', { exact: true }).waitFor();
    await page.locator('#connections-heading').scrollIntoViewIfNeeded();
    const endpoint = page.locator('.mcp-endpoint-url');
    const helpLink = page.getByRole('link', { name: connections.helpLink, exact: true });
    check('MCP: Site settings shows the Site MCP address and discreet contact link', await endpoint.isVisible() && (await endpoint.innerText()).trim() === resource && await helpLink.isVisible() && await helpLink.getAttribute('href') === 'https://yesid.dev/contact');
    await page.getByRole('button', { name: connections.copyEndpoint, exact: true }).click();
    await page.getByRole('button', { name: connections.copiedEndpoint, exact: true }).waitFor();
    check('MCP: Copy button copies the Site MCP address', await page.evaluate(() => navigator.clipboard.readText()) === resource);
    await page.screenshot({ path: resolve(shots, 'mcp-connections-1280.png'), fullPage: true });
    await page.getByRole('button', { name: connections.disconnectLabel.replace('{name}', 'E2E App'), exact: true }).click();
    await page.getByText(connections.disconnected.replace('{name}', 'E2E App'), { exact: true }).waitFor();
    check('MCP: disconnecting in Site settings ends the token at once and keeps the MCP address visible', (await listTools()).status === 401 && await page.getByText(connections.none, { exact: true }).isVisible() && await endpoint.isVisible());
    check('MCP: no script errors or security policy violations on consent and Site settings', problems.length === 0, problems.slice(0, 2).join(' | '));
  } finally {
    await context.close();
    await sql("DELETE FROM session WHERE userId='mcp-owner'; DELETE FROM membership WHERE user_id='mcp-owner'; DELETE FROM user WHERE id='mcp-owner';");
  }
}
