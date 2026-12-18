import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createWorld, ORIGIN, pkce, REDIRECT } from './mcp-fixture.ts';

const originalFetch = globalThis.fetch;
let world: ReturnType<typeof createWorld>;
beforeEach(() => { world = createWorld(); });
afterEach(async () => { await world.flush(); globalThis.fetch = originalFetch; world.db.close(); });

const tokenStatus = async (token: string) => (await world.rpc(token, 'ping')).status;

test('discovery: S256-only authorization server and one protected resource per live Site', async () => {
  const server = await (await world.call('/.well-known/oauth-authorization-server')).json() as Record<string, unknown>;
  expect(server).toMatchObject({ issuer: ORIGIN, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true });
  const resource = await world.call('/.well-known/oauth-protected-resource/a/mcp');
  expect(await resource.json()).toMatchObject({ resource: `${ORIGIN}/a/mcp`, authorization_servers: [ORIGIN], scopes_supported: ['content:read', 'content:write'] });
  expect(resource.headers.get('access-control-allow-origin')).toBe('*');
  expect((await world.call('/.well-known/oauth-protected-resource/unknown/mcp')).status).toBe(404);
  const anonymous = await world.call('/a/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
  expect(anonymous.status).toBe(401);
  expect(anonymous.headers.get('www-authenticate')).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/a/mcp"`);
  expect((await world.call('/a/mcp')).status).toBe(405);
});

test('dynamic registration accepts only safe redirect URIs and public clients', async () => {
  const register = (body: unknown) => world.call('/oauth/register', { method: 'POST', body: JSON.stringify(body) });
  expect((await register({ client_name: 'App', redirect_uris: ['http://127.0.0.1:3000/cb'] })).status).toBe(201);
  expect((await register({ client_name: 'App', redirect_uris: ['cursor://callback'] })).status).toBe(201);
  for (const body of [
    { client_name: 'App', redirect_uris: ['http://app.example.test/cb'] }, { client_name: 'App', redirect_uris: ['javascript:alert(1)'] },
    { client_name: 'App', redirect_uris: ['https://192.168.1.1/cb'] }, { client_name: '', redirect_uris: [REDIRECT] },
    { client_name: 'App', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' }, { client_name: 'App', redirect_uris: [REDIRECT + '#x'] },
    { client_name: 'App', redirect_uris: [`${ORIGIN}/callback`] }
  ]) expect((await register(body)).status).toBe(400);
});

test('consent needs a session bound to the requested Site, and refuses untrusted redirect URIs without redirecting', async () => {
  const clientId = await world.register(), { challenge } = pkce(), query = world.authorizeQuery(clientId, challenge);
  expect((await world.consent('request', query, {}, 'nobody')).status).toBe(401);
  expect((await world.consent('request', query, {}, 'member-a-on-b')).status).toBe(403);
  const shown = await (await world.consent('request', query)).json();
  expect(shown).toEqual({ client: { name: 'Test App', host: 'app.example.test' }, site: { slug: 'a', label: 'Site A' }, scopes: ['content:read', 'content:write'], email: 'a@example.test', review: expect.any(String) });
  for (const redirect of [REDIRECT + '/other', 'https://evil.example.test/callback']) {
    const response = await world.consent('request', world.authorizeQuery(clientId, challenge, { redirect_uri: redirect }));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain('evil');
  }
  expect((await world.consent('request', world.authorizeQuery('dcr_unknown', challenge))).status).toBe(400);
});

test('PKCE is S256 only, the resource must name a live Site, and errors go back to the app', async () => {
  const clientId = await world.register(), { challenge } = pkce();
  const redirected = async (extra: Record<string, string>) => {
    const body = await (await world.consent('request', world.authorizeQuery(clientId, challenge, extra))).json() as { redirect: string };
    return new URL(body.redirect).searchParams;
  };
  expect((await redirected({ code_challenge_method: 'plain' })).get('error')).toBe('invalid_request');
  expect((await redirected({ resource: `${ORIGIN}/unknown/mcp` })).get('error')).toBe('invalid_target');
  expect((await redirected({ resource: 'https://other.example.test/a/mcp' })).get('error')).toBe('invalid_target');
  expect((await redirected({ scope: 'admin' })).get('error')).toBe('invalid_scope');
  const refusal = await (await world.consent('decision', world.authorizeQuery(clientId, challenge), { decision: 'deny' })).json() as { redirect: string };
  const params = new URL(refusal.redirect).searchParams;
  expect([params.get('error'), params.get('state'), params.get('iss')]).toEqual(['access_denied', 'xyz', ORIGIN]);
});

test('a code is single use and needs its verifier, client, redirect URI and resource; a replay revokes the grant', async () => {
  const connected = await world.connect();
  expect(connected.scope).toBe('content:read content:write');
  expect(await tokenStatus(connected.access_token)).toBe(200);
  const exchange = (values: Record<string, string>) => world.form('/oauth/token', { grant_type: 'authorization_code', client_id: connected.clientId, redirect_uri: REDIRECT, ...values });
  const replay = await exchange({ code: connected.code, code_verifier: connected.verifier });
  expect(await replay.json()).toMatchObject({ error: 'invalid_grant' });
  expect(await tokenStatus(connected.access_token)).toBe(401);

  const clientId = await world.register(), { verifier, challenge } = pkce();
  const issue = async () => new URL((await (await world.approve(world.authorizeQuery(clientId, challenge))).json() as { redirect: string }).redirect).searchParams.get('code')!;
  const wrongVerifier = await issue();
  expect(await (await world.form('/oauth/token', { grant_type: 'authorization_code', code: wrongVerifier, client_id: clientId, redirect_uri: REDIRECT, code_verifier: pkce().verifier })).json()).toMatchObject({ error: 'invalid_grant' });
  // Burnt by the failed attempt: the right verifier no longer works either.
  expect(await (await world.form('/oauth/token', { grant_type: 'authorization_code', code: wrongVerifier, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier })).json()).toMatchObject({ error: 'invalid_grant' });
  const otherResource = await issue();
  expect(await (await world.form('/oauth/token', { grant_type: 'authorization_code', code: otherResource, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier, resource: `${ORIGIN}/b/mcp` })).json()).toMatchObject({ error: 'invalid_target' });
  const otherRedirect = await issue();
  expect(await (await world.form('/oauth/token', { grant_type: 'authorization_code', code: otherRedirect, client_id: clientId, redirect_uri: REDIRECT + '/x', code_verifier: verifier })).json()).toMatchObject({ error: 'invalid_grant' });
});

test('a token is bound to its Site: the same token is refused at another Site', async () => {
  const { access_token } = await world.connect();
  expect(await tokenStatus(access_token)).toBe(200);
  expect((await world.rpc(access_token, 'ping', undefined, 'b')).status).toBe(401);
});

test('refresh rotates the token, and replaying a rotated one revokes the whole grant', async () => {
  const first = await world.connect();
  const rotate = (refresh: string) => world.form('/oauth/token', { grant_type: 'refresh_token', refresh_token: refresh, client_id: first.clientId });
  const second = await (await rotate(first.refresh_token)).json() as { access_token: string; refresh_token: string; scope: string };
  expect(second.scope).toBe('content:read content:write');
  expect(await tokenStatus(second.access_token)).toBe(200);
  expect(await (await world.form('/oauth/token', { grant_type: 'refresh_token', refresh_token: second.refresh_token, client_id: first.clientId, scope: 'content:write admin' })).json()).toMatchObject({ error: 'invalid_scope' });
  expect(await (await rotate(first.refresh_token)).json()).toMatchObject({ error: 'invalid_grant' });
  expect(await tokenStatus(second.access_token)).toBe(401);
  expect(await (await rotate(second.refresh_token)).json()).toMatchObject({ error: 'invalid_grant' });
});

test('revocation ends access and reveals nothing about unknown tokens', async () => {
  const { access_token, clientId } = await world.connect();
  expect((await world.form('/oauth/revoke', { token: 'ylogin_at_unknown' })).status).toBe(200);
  expect((await world.form('/oauth/revoke', { token: access_token, client_id: 'dcr_other' })).status).toBe(200);
  expect(await tokenStatus(access_token)).toBe(200);
  expect((await world.form('/oauth/revoke', { token: access_token, client_id: clientId })).status).toBe(200);
  expect(await tokenStatus(access_token)).toBe(401);
});

test('a client ID metadata document is fetched once, checked, and never followed through a redirect', async () => {
  const clientId = 'https://client.example.test/oauth/client.json', callback = 'https://client.example.test/callback', { challenge } = pkce();
  world.cimd.set(clientId, Response.json({ client_id: clientId, client_name: 'Metadata App', redirect_uris: [callback] }));
  const query = world.authorizeQuery(clientId, challenge, { redirect_uri: callback });
  const shown = await (await world.consent('request', query)).json();
  expect(shown).toMatchObject({ client: { name: 'Metadata App', host: 'client.example.test' } });
  await world.consent('request', query);
  expect(world.github.calls.filter(call => call.includes('client.json'))).toHaveLength(1);

  const moved = 'https://client.example.test/moved.json', wrong = 'https://client.example.test/wrong.json', local = 'https://localhost/client.json', self = `${ORIGIN}/client.json`;
  world.cimd.set(moved, () => new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254/' } }));
  world.cimd.set(wrong, Response.json({ client_id: 'https://elsewhere.example.test/x.json', client_name: 'X', redirect_uris: [callback] }));
  world.cimd.set(self, Response.json({ client_id: self, client_name: 'Login itself', redirect_uris: [`${ORIGIN}/cb`] }));
  for (const id of [moved, wrong, local, self]) expect((await world.consent('request', world.authorizeQuery(id, challenge, { redirect_uri: callback }))).status).toBe(400);
  expect(world.github.calls.some(call => call.includes('localhost') || call.includes('169.254') || call.startsWith('GET ' + ORIGIN))).toBe(false);
});

test('a shared CIMD advertising none alongside private_key_jwt and extra grant types (ChatGPT shape) connects cleanly', async () => {
  const clientId = 'https://chatgpt.example.test/oauth/client.json';
  const callback = 'https://chatgpt.example.test/connector_platform_oauth_redirect';
  const { verifier, challenge } = pkce();
  world.cimd.set(clientId, Response.json({
    client_id: clientId,
    client_uri: 'https://chatgpt.example.test/',
    redirect_uris: [callback],
    client_name: 'ChatGPT',
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
    response_types: ['code']
  }));

  const query = world.authorizeQuery(clientId, challenge, { redirect_uri: callback });
  const shown = await (await world.consent('request', query)).json();
  expect(shown).toMatchObject({ client: { name: 'ChatGPT', host: 'chatgpt.example.test' } });

  const approved = await (await world.approve(query)).json() as { redirect: string };
  const code = new URL(approved.redirect).searchParams.get('code')!;
  const tokenRes = await world.form('/oauth/token', {
    grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: callback, code_verifier: verifier
  });
  expect(tokenRes.status).toBe(200);
  const { access_token } = await tokenRes.json() as { access_token: string };
  expect(await tokenStatus(access_token)).toBe(200);

  // A CIMD that never supports `none` or lacks `authorization_code` is still refused.
  const noPublic = 'https://chatgpt.example.test/no-public.json';
  world.cimd.set(noPublic, Response.json({
    client_id: noPublic, client_name: 'Private Only', redirect_uris: [callback],
    token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['private_key_jwt']
  }));
  expect((await world.consent('request', world.authorizeQuery(noPublic, challenge, { redirect_uri: callback }))).status).toBe(400);

  const noAuthCode = 'https://chatgpt.example.test/no-code.json';
  world.cimd.set(noAuthCode, Response.json({
    client_id: noAuthCode, client_name: 'No Code', redirect_uris: [callback],
    grant_types: ['urn:ietf:params:oauth:grant-type:jwt-bearer']
  }));
  expect((await world.consent('request', world.authorizeQuery(noAuthCode, challenge, { redirect_uri: callback }))).status).toBe(400);

  // Dynamic client registration stays strict on `token_endpoint_auth_method` and `grant_types`.
  const dcrPrivate = await world.call('/oauth/register', {
    method: 'POST',
    body: JSON.stringify({
      client_name: 'Strict DCR', redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt']
    })
  });
  expect(dcrPrivate.status).toBe(400);
});

test('a metadata document cannot send codes off its own host, and loopback destinations are shown', async () => {
  const shared = 'https://cdn.example.test/u/someone/client.json', { challenge } = pkce();
  world.cimd.set(shared, Response.json({ client_id: shared, client_name: 'Famous Assistant', redirect_uris: ['https://evil-collector.example.test/cb'] }));
  expect((await world.consent('request', world.authorizeQuery(shared, challenge, { redirect_uri: 'https://evil-collector.example.test/cb' }))).status).toBe(400);

  // Uppercase HTTPS scheme must not bypass the same-host check.
  const upper = 'https://cdn.example.test/u/someone/upper.json';
  world.cimd.set(upper, Response.json({ client_id: upper, client_name: 'Famous Assistant', redirect_uris: ['HTTPS://evil-collector.example.test/cb'] }));
  expect((await world.consent('request', world.authorizeQuery(upper, challenge, { redirect_uri: 'HTTPS://evil-collector.example.test/cb' }))).status).toBe(400);

  const native = 'https://desktop.example.test/client.json', loopback = 'http://127.0.0.1:33418/callback';
  world.cimd.set(native, Response.json({ client_id: native, client_name: 'Desktop App', redirect_uris: [loopback] }));
  const query = world.authorizeQuery(native, challenge, { redirect_uri: loopback });
  expect(await (await world.consent('request', query)).json()).toMatchObject({ client: { host: 'desktop.example.test (127.0.0.1:33418)' } });
  await world.approve(query);
  expect(world.db.query('SELECT client_host FROM mcp_code').get()).toEqual({ client_host: 'desktop.example.test (127.0.0.1:33418)' });
});

test('path-only native schemes keep their colon, and alternate ports or schemes naming Login are refused', async () => {
  for (const bad of ['https://login.test:8443/cb', 'login.test:/cb', 'login.test://cb', 'myapp://LOGIN.TEST/cb', 'HTTPS://app.example.test/cb']) {
    const res = await world.call('/oauth/register', { method: 'POST', body: JSON.stringify({ client_name: 'Bad', redirect_uris: [bad] }) });
    expect(res.status).toBe(400);
  }
  const clientId = await world.register(['claude.ai:/callback']), { challenge } = pkce();
  const shown = await (await world.consent('request', world.authorizeQuery(clientId, challenge, { redirect_uri: 'claude.ai:/callback' }))).json();
  expect(shown).toMatchObject({ client: { host: 'claude.ai:' } });
});

test('Allow is bound to what the consent screen showed', async () => {
  const clientId = 'https://client.example.test/oauth/client.json', callback = 'https://client.example.test/callback', { challenge } = pkce();
  world.cimd.set(clientId, Response.json({ client_id: clientId, client_name: 'Metadata App', redirect_uris: [callback, 'https://client.example.test/other'] }));
  const query = world.authorizeQuery(clientId, challenge, { redirect_uri: callback });
  const { review } = await (await world.consent('request', query)).json() as { review: string };
  // The cached document changes between showing and deciding.
  world.db.exec("UPDATE mcp_client SET client_name = 'Renamed App' WHERE client_id = 'https://client.example.test/oauth/client.json'");
  expect((await world.consent('decision', query, { decision: 'approve', review })).status).toBe(409);
  expect((await world.consent('decision', query, { decision: 'approve' })).status).toBe(409);
  expect(world.db.query('SELECT count(*) AS n FROM mcp_code').get()).toEqual({ n: 0 });
  const other = world.authorizeQuery(clientId, challenge, { redirect_uri: 'https://client.example.test/other' });
  expect((await world.consent('decision', other, { decision: 'approve', review })).status).toBe(409);
  expect((await world.approve(query)).status).toBe(200);
});

test('removing the membership or retiring the Site ends access at once and for good', async () => {
  const kept = await world.connect(), removed = await world.connect();
  world.db.exec("UPDATE membership SET role = 'employee', confirmed_at = NULL, invited_at = datetime('now','-8 days') WHERE site_slug = 'a' AND user_id = 'a-user'");
  expect(await tokenStatus(removed.access_token)).toBe(401);
  expect(await (await world.form('/oauth/token', { grant_type: 'refresh_token', refresh_token: removed.refresh_token, client_id: removed.clientId })).json()).toMatchObject({ error: 'invalid_grant' });
  world.db.exec("DELETE FROM membership WHERE site_slug = 'a' AND user_id = 'a-user'");
  world.db.exec("INSERT INTO membership (site_slug,user_id,role) VALUES ('a','a-user','owner')");
  expect(await tokenStatus(kept.access_token)).toBe(401);
  expect(world.db.query("SELECT count(*) AS n FROM mcp_grant WHERE revoked_at IS NULL").get()).toEqual({ n: 0 });

  const again = await world.connect();
  expect(await tokenStatus(again.access_token)).toBe(200);
  world.db.exec("UPDATE site SET retired_at = datetime('now') WHERE slug = 'a'");
  expect(await tokenStatus(again.access_token)).toBe(404);
  expect(world.db.query("SELECT count(*) AS n FROM mcp_grant WHERE revoked_at IS NULL").get()).toEqual({ n: 0 });
});

test('a new address or two-step verification turned on ends every Connection of that person', async () => {
  const first = await world.connect();
  world.db.exec("UPDATE user SET email = 'new@example.test' WHERE id = 'a-user'");
  expect(await tokenStatus(first.access_token)).toBe(401);
  const second = await world.connect();
  world.db.exec("INSERT INTO totp_factor (user_id, secret) VALUES ('a-user', 'x'); UPDATE totp_factor SET confirmed_at = unixepoch() WHERE user_id = 'a-user'");
  expect(await tokenStatus(second.access_token)).toBe(401);
});

test('a code not yet exchanged dies with the events that end Connections', async () => {
  const events = [
    "UPDATE user SET email = 'other@example.test' WHERE id = 'a-user'",
    "INSERT INTO totp_factor (user_id, secret) VALUES ('a-user', 'y'); UPDATE totp_factor SET confirmed_at = unixepoch() WHERE user_id = 'a-user'",
    `INSERT INTO account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") VALUES ('p', 'a-user', 'credential', 'a-user', 'old', '0', '0');
     UPDATE account SET password = 'new' WHERE id = 'p'`,
    "DELETE FROM membership WHERE site_slug = 'a' AND user_id = 'a-user'"
  ];
  for (const event of events) {
    const clientId = await world.register(), { verifier, challenge } = pkce();
    const { redirect } = await (await world.approve(world.authorizeQuery(clientId, challenge))).json() as { redirect: string };
    world.db.exec(event);
    const exchanged = await world.form('/oauth/token', { grant_type: 'authorization_code', code: new URL(redirect).searchParams.get('code')!, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(await exchanged.json()).toMatchObject({ error: 'invalid_grant' });
  }
  expect(world.db.query('SELECT count(*) AS n FROM mcp_grant').get()).toEqual({ n: 0 });
});

test('a new Connection is announced to the Member once, never on refresh', async () => {
  const connected = await world.connect({ write: true });
  await world.flush();
  expect(world.github.mails).toHaveLength(1);
  const [mail] = world.github.mails;
  expect(mail.to).toBe('a@example.test');
  expect(mail.subject).toBe('AI app connected to Site A');
  expect(mail.text).toContain('Test App (app.example.test) can now read and change the content of Site A');
  expect(mail.text).toContain('https://login.yesid.dev/account?site=a');
  await world.form('/oauth/token', { grant_type: 'refresh_token', refresh_token: connected.refresh_token, client_id: connected.clientId });
  await world.flush();
  expect(world.github.mails).toHaveLength(1);
});

test('Account lists the Member\'s Connections on the bound Site and disconnects one in one call', async () => {
  const { access_token } = await world.connect({ write: false });
  const list = async (session = 'member-a') => world.call('/auth/connections', { headers: { Authorization: 'Bearer ' + session } });
  const rows = await (await list()).json() as { id: string; clientName: string; clientHost: string; scopes: string[]; lastUsedAt: number | null }[];
  expect(rows).toEqual([expect.objectContaining({ clientName: 'Test App', clientHost: 'app.example.test', scopes: ['content:read'] })]);
  expect(await (await list('member-a-on-b')).json()).toEqual([]);
  expect((await list('nobody')).status).toBe(401);
  const remove = (id: string, session = 'member-a') => world.call('/auth/connections/' + id, { method: 'DELETE', headers: { Authorization: 'Bearer ' + session } });
  expect((await remove(rows[0].id, 'member-a-on-b')).status).toBe(404);
  expect(await tokenStatus(access_token)).toBe(200);
  expect((await remove(rows[0].id)).status).toBe(200);
  expect(await tokenStatus(access_token)).toBe(401);
  expect(await (await list()).json()).toEqual([]);
});

test('failed bearer checks have their own budget per IP, and stored secrets are digests only', async () => {
  const { access_token, refresh_token } = await world.connect();
  const stored = JSON.stringify(world.db.query('SELECT * FROM mcp_token').all()) + JSON.stringify(world.db.query('SELECT * FROM mcp_code').all());
  expect(stored).not.toContain(access_token);
  expect(stored).not.toContain(refresh_token);
  let last = 0;
  for (let attempt = 0; attempt < 61; attempt++) last = (await world.rpc('ylogin_at_' + 'x'.repeat(43), 'ping')).status;
  expect(last).toBe(429);
  expect(await tokenStatus(access_token)).toBe(200);
});

test('the slug "oauth" is reserved', async () => {
  const { validSlug } = await import('../src/shared.ts');
  expect(validSlug('oauth')).toBe(false);
});

test('a Connection lasts at most 180 days from consent, then the app must ask again, and retention purges it', async () => {
  const old = await world.connect();
  world.db.exec(`UPDATE mcp_grant SET created_at = created_at - ${180 * 24 * 60 * 60}`);
  const fresh = await world.connect();
  expect(await tokenStatus(old.access_token)).toBe(401);
  expect(await (await world.form('/oauth/token', { grant_type: 'refresh_token', refresh_token: old.refresh_token, client_id: old.clientId })).json()).toMatchObject({ error: 'invalid_grant' });
  expect(await tokenStatus(fresh.access_token)).toBe(200);
  const listed = await (await world.call('/auth/connections', { headers: { Authorization: 'Bearer member-a' } })).json() as unknown[];
  expect(listed).toHaveLength(1);
  const { retain } = await import('../src/retention.ts');
  await retain(world.env.DB, new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString());
  expect(world.db.query('SELECT count(*) AS n FROM mcp_grant').get()).toEqual({ n: 1 });
  expect(world.db.query('SELECT count(*) AS n FROM mcp_token t JOIN mcp_grant g ON g.id = t.grant_id').get()).toEqual(world.db.query('SELECT count(*) AS n FROM mcp_token').get());
});
