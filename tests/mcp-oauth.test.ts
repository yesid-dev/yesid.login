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
    { client_name: 'App', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' }, { client_name: 'App', redirect_uris: [REDIRECT + '#x'] }
  ]) expect((await register(body)).status).toBe(400);
});

test('consent needs a session bound to the requested Site, and refuses untrusted redirect URIs without redirecting', async () => {
  const clientId = await world.register(), { challenge } = pkce(), query = world.authorizeQuery(clientId, challenge);
  expect((await world.consent('request', query, {}, 'nobody')).status).toBe(401);
  expect((await world.consent('request', query, {}, 'member-a-on-b')).status).toBe(403);
  const shown = await (await world.consent('request', query)).json();
  expect(shown).toEqual({ client: { name: 'Test App', host: 'app.example.test' }, site: { slug: 'a', label: 'Site A' }, scopes: ['content:read', 'content:write'], email: 'a@example.test' });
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
  const issue = async () => new URL((await (await world.consent('decision', world.authorizeQuery(clientId, challenge), { decision: 'approve' })).json() as { redirect: string }).redirect).searchParams.get('code')!;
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
  const clientId = 'https://client.example.test/oauth/client.json', { challenge } = pkce();
  world.cimd.set(clientId, Response.json({ client_id: clientId, client_name: 'Metadata App', redirect_uris: [REDIRECT] }));
  const shown = await (await world.consent('request', world.authorizeQuery(clientId, challenge))).json();
  expect(shown).toMatchObject({ client: { name: 'Metadata App', host: 'client.example.test' } });
  await world.consent('request', world.authorizeQuery(clientId, challenge));
  expect(world.github.calls.filter(call => call.includes('client.json'))).toHaveLength(1);

  const moved = 'https://client.example.test/moved.json', wrong = 'https://client.example.test/wrong.json', local = 'https://localhost/client.json';
  world.cimd.set(moved, () => new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254/' } }));
  world.cimd.set(wrong, Response.json({ client_id: 'https://elsewhere.example.test/x.json', client_name: 'X', redirect_uris: [REDIRECT] }));
  for (const id of [moved, wrong, local]) expect((await world.consent('request', world.authorizeQuery(id, challenge))).status).toBe(400);
  expect(world.github.calls.some(call => call.includes('localhost') || call.includes('169.254'))).toBe(false);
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
