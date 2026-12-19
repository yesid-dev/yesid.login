/**
 * The HTTP surface: discovery documents, the OAuth endpoints apps call, the consent and Connections APIs the sign-in
 * app calls with a Member's bearer session, and the MCP endpoint of each Site.
 */
import { claimCode, connectionNoticeEmail, deliverMail, denied, emailLanguage, findSite, homeHtml, json, keyedDigest, LOGIN_HEADERS, validSlug, type Env } from './host.ts';
import { registerClient } from './clients.ts';
import { authenticate, checkAuthorization, exchangeCode, issueCode, listConnections, readParams, refresh, responseUrl, revokeConnection, revokeToken, type AuthorizationRequest, type Granted } from './grants.ts';
import { authorizationServerMetadata, PATHS, protectedResourceMetadata, resourceUri, SCOPE_READ, SCOPE_WRITE, wwwAuthenticate, type Scope } from './metadata.ts';
import { CORS_HEADERS, notFound, rateLimited, rejectNonPost, serve, unauthorized } from './protocol.ts';
import { readBounded } from './secrets.ts';
import { endpoint } from './tools.ts';

export interface SignedIn { id: string; email: string; siteSlug?: string | null }
export type ResolveMember = () => Promise<SignedIn | undefined>;

/** Per IP: app registrations, token and revocation requests, failed bearer checks. Per grant: tool calls and saves. Per Member: consent checks. */
const BUDGETS = {
  register: { domain: 'mcp-register', hour: 10, day: 30 },
  token: { domain: 'mcp-token', hour: 120, day: 1000 },
  authFail: { domain: 'mcp-auth-fail', hour: 60, day: 300 },
  call: { domain: 'mcp-call', hour: 600, day: 3000 },
  write: { domain: 'mcp-write', hour: 60, day: 200 },
  consent: { domain: 'mcp-consent', hour: 60, day: 200 }
} as const;
const MAX_FORM_BYTES = 16 * 1024;
const CONSENT_PATHS = ['/oauth/authorize/request', '/oauth/authorize/decision'];
const CONNECTION = /^\/auth\/connections\/([0-9a-f-]{36})$/;

const epoch = () => Math.floor(Date.now() / 1000);
const clientIp = (request: Request) => request.headers.get('cf-connecting-ip') ?? 'unknown';
const oauthJson = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Pragma: 'no-cache', ...CORS_HEADERS, ...extra } });
const oauthError = (error: string, description: string, status = 400) => oauthJson({ error, error_description: description }, status);
const preflight = (methods: string) => new Response(null, { status: 204, headers: { ...CORS_HEADERS, 'Access-Control-Allow-Methods': methods } });

async function readForm(request: Request) {
  const raw = await readBounded(request, MAX_FORM_BYTES);
  return raw === null ? 'too-large' as const : readParams(new URLSearchParams(raw));
}

/** Tells the Member's address about a new Connection, once, when its grant opens. Never on refresh. */
async function noticeConnection(env: Env, ctx: ExecutionContext, granted: Granted): Promise<void> {
  try {
    const row = await env.DB.prepare('SELECT u.email, s.label FROM user u, site s WHERE u.id = ? AND s.slug = ?').bind(granted.userId, granted.slug).first<{ email: string; label: string }>();
    if (!row) return;
    const notice = connectionNoticeEmail({ site: row.label, slug: granted.slug, app: granted.clientName, host: granted.clientHost, write: granted.write }, emailLanguage(granted.language));
    ctx.waitUntil(deliverMail(env, { to: row.email, ...notice }, { label: 'Connection notice', alertKind: 'security-notice', idempotencyKey: `connection-${granted.id}` }));
  } catch { console.error('Connection notice unavailable'); }
}

async function tokenEndpoint(request: Request, env: Env, ctx: ExecutionContext, origin: string): Promise<Response> {
  if (!await claimCode(env.DB, env.BETTER_AUTH_SECRET, clientIp(request), BUDGETS.token)) return oauthError('temporarily_unavailable', 'rate limit exceeded', 429);
  const params = await readForm(request);
  if (params === 'too-large') return oauthError('invalid_request', 'request body too large', 413);
  if (!params) return oauthError('invalid_request', 'duplicate parameters are not allowed');
  const run = params.grant_type === 'authorization_code' ? exchangeCode : params.grant_type === 'refresh_token' ? refresh : undefined;
  if (!run) return oauthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
  const result = await run(env.DB, env.BETTER_AUTH_SECRET, params, origin, epoch());
  if (!result.ok) return oauthError(result.error, result.description);
  if (result.granted) await noticeConnection(env, ctx, result.granted);
  return oauthJson(result.response);
}

async function registerEndpoint(request: Request, env: Env): Promise<Response> {
  if (!await claimCode(env.DB, env.BETTER_AUTH_SECRET, clientIp(request), BUDGETS.register)) return oauthError('temporarily_unavailable', 'rate limit exceeded', 429);
  const raw = await readBounded(request, MAX_FORM_BYTES);
  if (raw === null) return oauthError('invalid_client_metadata', 'request body too large', 413);
  let metadata: unknown;
  try { metadata = JSON.parse(raw); } catch { return oauthError('invalid_client_metadata', 'body must be valid JSON'); }
  const result = await registerClient(env.DB, metadata, epoch(), new URL(request.url).origin);
  return result.ok ? oauthJson(result.response, 201) : oauthError(result.error, result.description);
}

async function revokeEndpoint(request: Request, env: Env): Promise<Response> {
  if (!await claimCode(env.DB, env.BETTER_AUTH_SECRET, clientIp(request), BUDGETS.token)) return oauthError('temporarily_unavailable', 'rate limit exceeded', 429);
  const params = await readForm(request);
  if (params === 'too-large') return oauthError('invalid_request', 'request body too large', 413);
  if (!params || !await revokeToken(env.DB, env.BETTER_AUTH_SECRET, params, epoch())) return oauthError('invalid_request', 'token is required');
  return new Response(null, { status: 200, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } });
}

/**
 * What the consent screen showed, as a keyed digest: Allow is accepted only for exactly that app, destination, Site and
 * scopes, so a metadata document that changes between showing and deciding cannot swap in another destination.
 */
const reviewOf = (env: Env, request: AuthorizationRequest) => keyedDigest(env.BETTER_AUTH_SECRET, 'mcp-consent-review',
  JSON.stringify([request.client.clientId, request.client.clientName, request.host, request.redirectUri, request.scopes, request.slug]));

/**
 * The consent screen's API. The Member's bearer session comes first, so only a signed-in Member makes Login look up an
 * app (and fetch its metadata document); the session must be bound to the Site the request names.
 */
async function consent(request: Request, env: Env, origin: string, path: string, resolveMember: ResolveMember): Promise<Response> {
  if (request.method !== 'POST') return denied('Not allowed', 405);
  const member = await resolveMember();
  if (!member) return denied('Sign in required', 401);
  if (!member.siteSlug || !validSlug(member.siteSlug)) return denied('Not allowed', 403);
  if (!await claimCode(env.DB, env.BETTER_AUTH_SECRET, member.id, BUDGETS.consent)) return denied('Try later', 429);
  const raw = await readBounded(request, MAX_FORM_BYTES);
  let body: { query?: unknown; decision?: unknown; write?: unknown; review?: unknown } | null = null;
  try { body = raw === null ? null : JSON.parse(raw); } catch { /* refused below */ }
  const params = typeof body?.query === 'string' ? readParams(new URLSearchParams(body.query)) : null;
  if (!params) return json({ error: 'invalid_request' }, 400);
  const now = epoch(), checked = await checkAuthorization(env.DB, params, origin, now, fetch);
  if (!checked.ok) return checked.redirect ? json({ redirect: checked.url }) : json({ error: 'invalid_request' }, 400);
  const { request: authorization } = checked;
  if (authorization.slug !== member.siteSlug) return denied('Not allowed', 403);
  if (path === '/oauth/authorize/request') {
    return json({
      client: { name: authorization.client.clientName, host: authorization.host }, site: { slug: authorization.slug, label: authorization.label },
      scopes: authorization.scopes, email: member.email, review: await reviewOf(env, authorization)
    });
  }
  if (body?.decision === 'deny') return json({ redirect: responseUrl(origin, authorization.redirectUri, authorization.state, { error: 'access_denied', description: 'The Member denied access' }) });
  if (body?.decision !== 'approve') return json({ error: 'invalid_request' }, 400);
  if (body.review !== await reviewOf(env, authorization)) return json({ error: 'changed' }, 409);
  const scopes: Scope[] = body.write === true && authorization.scopes.includes(SCOPE_WRITE) ? [SCOPE_READ, SCOPE_WRITE] : [SCOPE_READ];
  const code = await issueCode(env.DB, env.BETTER_AUTH_SECRET, authorization, member.id, scopes, now, emailLanguage(request.headers.get('X-Login-Language')));
  return code ? json({ redirect: responseUrl(origin, authorization.redirectUri, authorization.state, { code }) }) : denied('Not allowed', 403);
}

/** Account's list of the Member's Connections on the bound Site, and one-click disconnection. */
async function connections(request: Request, env: Env, path: string, resolveMember: ResolveMember): Promise<Response> {
  const member = await resolveMember();
  if (!member) return denied('Sign in required', 401);
  if (!member.siteSlug || !validSlug(member.siteSlug)) return denied('Not allowed', 403);
  if (path === '/auth/connections') return request.method === 'GET' ? json(await listConnections(env.DB, member.id, member.siteSlug, epoch())) : denied('Not allowed', 405);
  const id = CONNECTION.exec(path)?.[1];
  if (!id) return denied('Not found', 404);
  if (request.method !== 'DELETE') return denied('Not allowed', 405);
  return await revokeConnection(env.DB, member.id, member.siteSlug, id, epoch()) ? json({ success: true }) : denied('Not found', 404);
}

async function mcp(request: Request, env: Env, ctx: ExecutionContext, origin: string, slug: string): Promise<Response> {
  if (request.method === 'OPTIONS') return preflight('POST, OPTIONS');
  const notPost = rejectNonPost(request);
  if (notPost) return notPost;
  const site = await findSite(env.DB, slug);
  if (!site) return notFound();
  const auth = await authenticate(env.DB, env.BETTER_AUTH_SECRET, request.headers.get('Authorization'), resourceUri(origin, slug), epoch());
  if (typeof auth === 'string') {
    // Only failures spend this budget, so a flood of bad tokens never slows a valid one.
    if (!await claimCode(env.DB, env.BETTER_AUTH_SECRET, clientIp(request), BUDGETS.authFail)) return rateLimited();
    return unauthorized(wwwAuthenticate(origin, slug, auth === 'invalid' ? 'invalid_token' : undefined));
  }
  if (!await claimCode(env.DB, env.BETTER_AUTH_SECRET, auth.grantId, BUDGETS.call)) return rateLimited();
  const claimWrite = async () => !!await claimCode(env.DB, env.BETTER_AUTH_SECRET, auth.grantId, BUDGETS.write);
  return serve(request, endpoint({ env, ctx, origin, site, userId: auth.userId, clientName: auth.clientName, clientHost: auth.clientHost, claimWrite }, auth.scopes, wwwAuthenticate(origin, slug, 'insufficient_scope')));
}

export async function route(request: Request, url: URL, env: Env, ctx: ExecutionContext, resolveMember: ResolveMember): Promise<Response | undefined> {
  const path = url.pathname, origin = url.origin;
  if (path === PATHS.authorizationServer) {
    return request.method === 'OPTIONS' ? preflight('GET, OPTIONS') : oauthJson(authorizationServerMetadata(origin), 200, { 'Cache-Control': 'public, max-age=300' });
  }
  if (path.startsWith(PATHS.protectedResource + '/')) {
    if (request.method === 'OPTIONS') return preflight('GET, OPTIONS');
    const slug = /^\/([^/]+)\/mcp$/.exec(path.slice(PATHS.protectedResource.length))?.[1];
    const site = slug ? await findSite(env.DB, slug) : null;
    return site ? oauthJson(protectedResourceMetadata(origin, site.slug, site.label), 200, { 'Cache-Control': 'public, max-age=300' }) : oauthJson({ error: 'not_found' }, 404);
  }
  if (path === PATHS.token || path === PATHS.register || path === PATHS.revoke) {
    if (request.method === 'OPTIONS') return preflight('POST, OPTIONS');
    if (request.method !== 'POST') return oauthError('invalid_request', 'use POST', 405);
    return path === PATHS.token ? tokenEndpoint(request, env, ctx, origin) : path === PATHS.register ? registerEndpoint(request, env) : revokeEndpoint(request, env);
  }
  if (path === PATHS.authorize) {
    // The consent screen is the sign-in app: the browser must load it to supply the Member's bearer session.
    return request.method === 'GET' ? new Response(homeHtml(url.searchParams.get('lang')), { headers: { ...LOGIN_HEADERS, 'Content-Type': 'text/html; charset=utf-8' } }) : denied('Not allowed', 405);
  }
  if (CONSENT_PATHS.includes(path)) return consent(request, env, origin, path, resolveMember);
  if (path === '/auth/connections' || path.startsWith('/auth/connections/')) return connections(request, env, path, resolveMember);
  const slug = /^\/([^/]+)\/mcp$/.exec(path)?.[1];
  return slug ? mcp(request, env, ctx, origin, slug) : undefined;
}
