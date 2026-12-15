/**
 * OAuth 2.1 grants: the authorization request, single-use PKCE (`S256` only) codes, access and rotating refresh tokens
 * bound to one Member, one Site and that Site's resource, RFC 7009 revocation, bearer authentication, and Account's list
 * of Connections.
 *
 * A replayed code or rotated refresh token revokes the whole grant it belongs to. A grant works only while its Member is
 * still eligible on a Site that is not retired: every code, refresh and call checks membership again in the same query.
 */
import { eligible, findSite } from './host.ts';
import { resolveClient, touchClient, type OAuthClient } from './clients.ts';
import { appHost, isAllowedRedirectUri, matchesRegisteredRedirectUri } from './hosts.ts';
import { parseScopes, resourceSlug, resourceUri, storedScopes, type Scope } from './metadata.ts';
import { hasSecretShape, newSecret, pkceChallenge, sameString, secretDigest } from './secrets.ts';

const CODE_SECONDS = 5 * 60;
const ACCESS_SECONDS = 60 * 60;
const REFRESH_SECONDS = 30 * 24 * 60 * 60;
/** However often it refreshes, a Connection lasts at most this long from consent; then the app must ask again. */
export const MAX_GRANT_SECONDS = 180 * 24 * 60 * 60;
const LAST_USED_INTERVAL = 5 * 60;
const MAX_STATE = 1024;
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const BEARER = /^Bearer +(\S+) *$/i;
/** Whether grant `g` still has an eligible Member on a live Site. */
const LIVE_MEMBER = `EXISTS (SELECT 1 FROM membership m JOIN site s ON s.slug = m.site_slug AND s.retired_at IS NULL
  WHERE m.site_slug = g.site_slug AND m.user_id = g.user_id AND ${eligible})`;

export type OAuthParams = Readonly<Record<string, string | undefined>>;

/** Request parameters, or null when one repeats (RFC 6749 section 3.1). */
export function readParams(search: URLSearchParams): OAuthParams | null {
  const params: Record<string, string> = Object.create(null);
  for (const [key, value] of search) {
    if (Object.hasOwn(params, key)) return null;
    params[key] = value;
  }
  return params;
}

export interface AuthorizationRequest {
  client: OAuthClient; host: string; redirectUri: string; state: string | null; scopes: Scope[]; codeChallenge: string;
  resource: string; slug: string; label: string;
}
type RedirectableError = 'invalid_request' | 'unsupported_response_type' | 'invalid_scope' | 'invalid_target';
export type AuthorizationCheck =
  | { ok: true; request: AuthorizationRequest }
  /** The app or its redirect URI is not trusted: show the error, never redirect. */
  | { ok: false; redirect: false }
  | { ok: false; redirect: true; url: string };

/** The URL that answers the app: the code or the error, its `state`, and `iss` (RFC 9207). */
export function responseUrl(origin: string, redirectUri: string, state: string | null, answer: { code: string } | { error: string; description?: string }): string {
  const url = new URL(redirectUri);
  if ('code' in answer) url.searchParams.set('code', answer.code);
  else {
    url.searchParams.set('error', answer.error);
    if (answer.description) url.searchParams.set('error_description', answer.description);
  }
  if (state !== null) url.searchParams.set('state', state);
  url.searchParams.set('iss', origin);
  return url.href;
}

/**
 * Checks an authorization request. The app and its redirect URI come first (failures are shown, never redirected); then
 * `response_type=code`, a PKCE `S256` challenge, the scopes, and the resource, which must name a live Site.
 */
export async function checkAuthorization(db: D1Database, params: OAuthParams, origin: string, now: number, fetchFn: typeof fetch): Promise<AuthorizationCheck> {
  const client = await resolveClient(db, params.client_id ?? '', now, fetchFn, origin);
  if (!client) return { ok: false, redirect: false };
  const requested = params.redirect_uri;
  let redirectUri: string;
  if (!requested) {
    if (client.redirectUris.length !== 1) return { ok: false, redirect: false };
    redirectUri = client.redirectUris[0];
  } else if (isAllowedRedirectUri(requested) && matchesRegisteredRedirectUri(client.redirectUris, requested)) redirectUri = requested;
  else return { ok: false, redirect: false };
  // A loopback variant of a registered URI may differ by port, which could land on Login itself.
  if (new URL(redirectUri).host === new URL(origin).host) return { ok: false, redirect: false };
  if ((params.state?.length ?? 0) > MAX_STATE) return { ok: false, redirect: false };
  const state = params.state ? params.state : null;
  const fail = (error: RedirectableError, description: string): AuthorizationCheck => ({ ok: false, redirect: true, url: responseUrl(origin, redirectUri, state, { error, description }) });

  if (params.response_type !== 'code') return fail('unsupported_response_type', 'response_type must be code');
  if (params.code_challenge_method !== 'S256') return fail('invalid_request', 'code_challenge_method must be S256');
  const codeChallenge = params.code_challenge ?? '';
  if (!CODE_CHALLENGE.test(codeChallenge)) return fail('invalid_request', 'code_challenge is required');
  const scopes = parseScopes(params.scope);
  if (!scopes) return fail('invalid_scope', 'unknown scope');
  const slug = resourceSlug(origin, params.resource);
  const site = slug ? await findSite(db, slug) : null;
  if (!slug || !site) return fail('invalid_target', 'resource must name a Site at ' + origin + '/<site>/mcp');
  return {
    ok: true,
    request: { client, host: appHost(client.kind, client.clientId, redirectUri), redirectUri, state, scopes, codeChallenge, resource: resourceUri(origin, slug), slug, label: site.label }
  };
}

/**
 * Issues a five-minute single-use code once the Member approved, for `approved` scopes within those requested. Nothing
 * is issued unless the Member is eligible on that Site now.
 */
export async function issueCode(db: D1Database, secret: string, request: AuthorizationRequest, userId: string, approved: Scope[], now: number, language: string): Promise<string | null> {
  if (!approved.length || approved.some(scope => !request.scopes.includes(scope))) return null;
  const code = newSecret('code');
  const result = await db.prepare(`INSERT INTO mcp_code (code_digest, client_id, client_name, client_host, user_id, site_slug, redirect_uri,
      code_challenge, scopes, resource, expires_at, language)
    SELECT ?1, ?2, ?3, ?4, m.user_id, m.site_slug, ?7, ?8, ?9, ?10, ?11, ?12 FROM membership m JOIN site s ON s.slug = m.site_slug AND s.retired_at IS NULL
    WHERE m.site_slug = ?6 AND m.user_id = ?5 AND ${eligible}`)
    .bind(await secretDigest(secret, 'code', code), request.client.clientId, request.client.clientName, request.host, userId, request.slug,
      request.redirectUri, request.codeChallenge, JSON.stringify(request.scopes.filter(scope => approved.includes(scope))), request.resource, now + CODE_SECONDS, language)
    .run();
  return result.meta.changes === 1 ? code : null;
}

export interface TokenResponse { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string }
type TokenError = 'invalid_request' | 'invalid_grant' | 'invalid_scope' | 'invalid_target' | 'unsupported_grant_type';
/** A Connection the code exchange just opened, for its notice to the Member. */
export interface Granted { id: string; userId: string; slug: string; clientName: string; clientHost: string; write: boolean; language: string }
export type TokenResult = { ok: true; response: TokenResponse; granted?: Granted } | { ok: false; error: TokenError; description: string };
const tokenError = (error: TokenError, description: string): TokenResult => ({ ok: false, error, description });

/** One token for live grant `?2` whose Member is still eligible; applied only when the statement before it changed a row. */
const INSERT_TOKEN = `INSERT INTO mcp_token (token_digest, grant_id, kind, expires_at)
  SELECT ?1, g.id, ?3, ?4 FROM mcp_grant g WHERE changes() > 0 AND g.id = ?2 AND g.revoked_at IS NULL AND ${LIVE_MEMBER}`;

async function newPair(db: D1Database, secret: string, grantId: string, now: number) {
  const access = newSecret('access'), refresh = newSecret('refresh');
  return {
    response: (scopes: Scope[]): TokenResult => ({ ok: true, response: { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: scopes.join(' ') } }),
    statements: [
      db.prepare(INSERT_TOKEN).bind(await secretDigest(secret, 'access', access), grantId, 'access', now + ACCESS_SECONDS),
      db.prepare(INSERT_TOKEN).bind(await secretDigest(secret, 'refresh', refresh), grantId, 'refresh', now + REFRESH_SECONDS)
    ]
  };
}

/** Revokes a grant and every token issued under it. */
async function revokeFamily(db: D1Database, grantId: string, now: number): Promise<boolean> {
  const [grant] = await db.batch([
    db.prepare('UPDATE mcp_grant SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL').bind(grantId, now),
    db.prepare('UPDATE mcp_token SET revoked_at = ?2 WHERE grant_id = ?1 AND revoked_at IS NULL').bind(grantId, now)
  ]);
  return grant.meta.changes > 0;
}

interface CodeRow {
  client_id: string; client_name: string; client_host: string; user_id: string; site_slug: string; redirect_uri: string;
  code_challenge: string; scopes: string; resource: string; expires_at: number; consumed_at: number | null; grant_id: string | null; language: string;
}

/**
 * `grant_type=authorization_code`: checks the code (client, exact redirect URI, resource, expiry, PKCE verifier in
 * constant time), consumes it once and opens a grant. A code that fails a check is burnt; a code used twice revokes the
 * grant it opened.
 */
export async function exchangeCode(db: D1Database, secret: string, params: OAuthParams, origin: string, now: number): Promise<TokenResult> {
  const code = params.code ?? '', clientId = params.client_id ?? '', redirectUri = params.redirect_uri ?? '', verifier = params.code_verifier ?? '';
  if (!code || !clientId || !redirectUri || !verifier) return tokenError('invalid_request', 'code, client_id, redirect_uri and code_verifier are required');
  if (!hasSecretShape('code', code)) return tokenError('invalid_grant', 'invalid code');
  const digest = await secretDigest(secret, 'code', code);
  const row = await db.prepare(`SELECT client_id, client_name, client_host, user_id, site_slug, redirect_uri, code_challenge, scopes, resource,
    expires_at, consumed_at, grant_id, language FROM mcp_code WHERE code_digest = ?`).bind(digest).first<CodeRow>();
  if (!row) return tokenError('invalid_grant', 'invalid code');
  const replayed = async () => {
    const raced = await db.prepare('SELECT grant_id FROM mcp_code WHERE code_digest = ?').bind(digest).first<{ grant_id: string | null }>();
    if (raced?.grant_id) await revokeFamily(db, raced.grant_id, now);
    return tokenError('invalid_grant', 'code already used');
  };
  if (row.consumed_at !== null) return replayed();
  if (row.expires_at <= now) return tokenError('invalid_grant', 'code expired');
  const burn = async (error: TokenError, description: string) => {
    const burnt = await db.prepare('UPDATE mcp_code SET consumed_at = ?1 WHERE code_digest = ?2 AND consumed_at IS NULL').bind(now, digest).run();
    return burnt.meta.changes === 1 ? tokenError(error, description) : replayed();
  };
  if (row.client_id !== clientId) return burn('invalid_grant', 'code issued to another client');
  if (row.redirect_uri !== redirectUri) return burn('invalid_grant', 'redirect_uri mismatch');
  const slug = params.resource === undefined ? row.site_slug : resourceSlug(origin, params.resource);
  if (!slug || resourceUri(origin, slug) !== row.resource) return burn('invalid_target', 'resource mismatch');
  if (!CODE_VERIFIER.test(verifier) || !sameString(await pkceChallenge(verifier), row.code_challenge)) return burn('invalid_grant', 'invalid code_verifier');

  const grantId = crypto.randomUUID(), scopes = storedScopes(row.scopes);
  const pair = await newPair(db, secret, grantId, now);
  const results = await db.batch([
    db.prepare('UPDATE mcp_code SET consumed_at = ?1, grant_id = ?2 WHERE code_digest = ?3 AND consumed_at IS NULL AND expires_at > ?1').bind(now, grantId, digest),
    db.prepare(`INSERT INTO mcp_grant (id, client_id, client_name, client_host, user_id, site_slug, scopes, resource, created_at)
      SELECT ?1, ?2, ?3, ?4, m.user_id, m.site_slug, ?7, ?8, ?9 FROM membership m JOIN site s ON s.slug = m.site_slug AND s.retired_at IS NULL
      WHERE changes() > 0 AND m.site_slug = ?6 AND m.user_id = ?5 AND ${eligible}`)
      .bind(grantId, row.client_id, row.client_name, row.client_host, row.user_id, row.site_slug, JSON.stringify(scopes), row.resource, now),
    ...pair.statements
  ]);
  if (results[0].meta.changes !== 1) return replayed();
  if (results[3].meta.changes !== 1) return tokenError('invalid_grant', 'access to this Site has ended');
  return {
    ...pair.response(scopes) as { ok: true; response: TokenResponse },
    granted: { id: grantId, userId: row.user_id, slug: row.site_slug, clientName: row.client_name, clientHost: row.client_host, write: scopes.includes('content:write'), language: row.language }
  };
}

interface RefreshRow {
  grant_id: string; expires_at: number; rotated_at: number | null; revoked_at: number | null; client_id: string; scopes: string;
  resource: string; grant_revoked_at: number | null; grant_created_at: number; live: number;
}

/**
 * `grant_type=refresh_token`: rotates the refresh token once and issues a fresh pair under the same grant and scopes. A
 * refresh token used after its rotation revokes the grant and every token under it.
 */
export async function refresh(db: D1Database, secret: string, params: OAuthParams, origin: string, now: number): Promise<TokenResult> {
  const token = params.refresh_token ?? '', clientId = params.client_id ?? '';
  if (!token || !clientId) return tokenError('invalid_request', 'refresh_token and client_id are required');
  if (!hasSecretShape('refresh', token)) return tokenError('invalid_grant', 'invalid refresh_token');
  const digest = await secretDigest(secret, 'refresh', token);
  const row = await db.prepare(`SELECT t.grant_id, t.expires_at, t.rotated_at, t.revoked_at, g.client_id, g.scopes, g.resource,
      g.revoked_at AS grant_revoked_at, g.created_at AS grant_created_at, ${LIVE_MEMBER} AS live
    FROM mcp_token t JOIN mcp_grant g ON g.id = t.grant_id WHERE t.token_digest = ? AND t.kind = 'refresh'`).bind(digest).first<RefreshRow>();
  if (!row || row.client_id !== clientId) return tokenError('invalid_grant', 'invalid refresh_token');
  if (row.rotated_at !== null) { await revokeFamily(db, row.grant_id, now); return tokenError('invalid_grant', 'refresh_token already used'); }
  if (row.revoked_at !== null || row.grant_revoked_at !== null || row.expires_at <= now) return tokenError('invalid_grant', 'refresh_token expired or revoked');
  if (!row.live) return tokenError('invalid_grant', 'access to this Site has ended');
  if (now - row.grant_created_at >= MAX_GRANT_SECONDS) return tokenError('invalid_grant', 'this connection has expired: ask for consent again');
  const scopes = storedScopes(row.scopes);
  if (params.scope?.trim()) {
    const asked = parseScopes(params.scope);
    if (!asked || asked.some(scope => !scopes.includes(scope))) return tokenError('invalid_scope', 'scope exceeds the grant');
  }
  if (params.resource !== undefined) {
    const slug = resourceSlug(origin, params.resource);
    if (!slug || resourceUri(origin, slug) !== row.resource) return tokenError('invalid_target', 'resource mismatch');
  }
  const pair = await newPair(db, secret, row.grant_id, now);
  const results = await db.batch([
    db.prepare(`UPDATE mcp_token SET rotated_at = ?1 WHERE token_digest = ?2 AND kind = 'refresh' AND rotated_at IS NULL AND revoked_at IS NULL AND expires_at > ?1`).bind(now, digest),
    ...pair.statements,
    touchClient(db, row.client_id, now)
  ]);
  if (results[0].meta.changes !== 1) { await revokeFamily(db, row.grant_id, now); return tokenError('invalid_grant', 'refresh_token already used'); }
  if (results[2].meta.changes !== 1) return tokenError('invalid_grant', 'grant revoked');
  return pair.response(scopes);
}

/**
 * RFC 7009: revokes the grant an access or refresh token belongs to. Unknown, malformed or revoked tokens, and a
 * `client_id` that does not own the token, all answer the same without revealing anything.
 */
export async function revokeToken(db: D1Database, secret: string, params: OAuthParams, now: number): Promise<boolean> {
  const token = params.token ?? '';
  if (!token) return false;
  const kind = hasSecretShape('access', token) ? 'access' : hasSecretShape('refresh', token) ? 'refresh' : null;
  if (!kind) return true;
  const row = await db.prepare(`SELECT t.grant_id, g.client_id FROM mcp_token t JOIN mcp_grant g ON g.id = t.grant_id WHERE t.token_digest = ? AND t.kind = ?`)
    .bind(await secretDigest(secret, kind, token), kind).first<{ grant_id: string; client_id: string }>();
  if (row && (params.client_id === undefined || params.client_id === row.client_id)) await revokeFamily(db, row.grant_id, now);
  return true;
}

export interface Bearer { grantId: string; userId: string; slug: string; clientName: string; clientHost: string; scopes: Scope[] }
interface BearerRow {
  grant_id: string; expires_at: number; revoked_at: number | null; client_name: string; client_host: string; user_id: string; site_slug: string;
  scopes: string; resource: string; last_used_at: number | null; grant_revoked_at: number | null; grant_created_at: number; live: number;
}

/**
 * `Authorization: Bearer <access token>` for `resource`: the token must be live, its grant not revoked, its resource this
 * one, and its Member still eligible on a live Site.
 */
export async function authenticate(db: D1Database, secret: string, authorization: string | null, resource: string, now: number): Promise<Bearer | 'missing' | 'invalid'> {
  const token = BEARER.exec(authorization ?? '')?.[1];
  if (!token) return 'missing';
  if (!hasSecretShape('access', token)) return 'invalid';
  const row = await db.prepare(`SELECT t.grant_id, t.expires_at, t.revoked_at, g.client_name, g.client_host, g.user_id, g.site_slug, g.scopes,
      g.resource, g.last_used_at, g.revoked_at AS grant_revoked_at, g.created_at AS grant_created_at, ${LIVE_MEMBER} AS live
    FROM mcp_token t JOIN mcp_grant g ON g.id = t.grant_id WHERE t.token_digest = ? AND t.kind = 'access'`)
    .bind(await secretDigest(secret, 'access', token)).first<BearerRow>();
  if (!row || row.revoked_at !== null || row.grant_revoked_at !== null || row.expires_at <= now || row.resource !== resource || !row.live
    || now - row.grant_created_at >= MAX_GRANT_SECONDS) return 'invalid';
  if (row.last_used_at === null || now - row.last_used_at >= LAST_USED_INTERVAL) {
    await db.prepare('UPDATE mcp_grant SET last_used_at = ?1 WHERE id = ?2').bind(now, row.grant_id).run();
  }
  return { grantId: row.grant_id, userId: row.user_id, slug: row.site_slug, clientName: row.client_name, clientHost: row.client_host, scopes: storedScopes(row.scopes) };
}

export interface Connection { id: string; clientName: string; clientHost: string; scopes: Scope[]; createdAt: number; lastUsedAt: number | null }

/** The Member's live Connections on one Site: grants not revoked, with a refresh token still usable. */
export async function listConnections(db: D1Database, userId: string, slug: string, now: number): Promise<Connection[]> {
  const { results } = await db.prepare(`SELECT g.id, g.client_name, g.client_host, g.scopes, g.created_at, g.last_used_at FROM mcp_grant g
    WHERE g.user_id = ?1 AND g.site_slug = ?2 AND g.revoked_at IS NULL AND g.created_at > ?3 - ?4 AND EXISTS (SELECT 1 FROM mcp_token t WHERE t.grant_id = g.id
      AND t.kind = 'refresh' AND t.rotated_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > ?3)
    ORDER BY coalesce(g.last_used_at, g.created_at) DESC, g.id LIMIT 100`).bind(userId, slug, now, MAX_GRANT_SECONDS)
    .all<{ id: string; client_name: string; client_host: string; scopes: string; created_at: number; last_used_at: number | null }>();
  return results.map(row => ({ id: row.id, clientName: row.client_name, clientHost: row.client_host, scopes: storedScopes(row.scopes), createdAt: row.created_at, lastUsedAt: row.last_used_at }));
}

/** Disconnects one of the Member's own Connections on that Site. */
export async function revokeConnection(db: D1Database, userId: string, slug: string, id: string, now: number): Promise<boolean> {
  const owned = await db.prepare('SELECT id FROM mcp_grant WHERE id = ? AND user_id = ? AND site_slug = ? AND revoked_at IS NULL').bind(id, userId, slug).first();
  return !!owned && revokeFamily(db, id, now);
}
