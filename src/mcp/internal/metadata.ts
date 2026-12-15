/**
 * Scopes, the per-Site protected resource and the discovery documents: RFC 9728 protected resource metadata (one
 * document per Site, path-suffixed), RFC 8414 authorization server metadata, RFC 8707 resource indicators, and the
 * `WWW-Authenticate` challenge that points an app at them.
 */
import { validSlug } from './host.ts';

export const SCOPE_READ = 'content:read';
export const SCOPE_WRITE = 'content:write';
export const SCOPES = [SCOPE_READ, SCOPE_WRITE] as const;
export type Scope = typeof SCOPES[number];

export const PATHS = {
  authorize: '/oauth/authorize',
  token: '/oauth/token',
  register: '/oauth/register',
  revoke: '/oauth/revoke',
  authorizationServer: '/.well-known/oauth-authorization-server',
  protectedResource: '/.well-known/oauth-protected-resource'
} as const;

/** The one resource a token can be for: `<origin>/<slug>/mcp`, without a trailing slash. */
export const resourceUri = (origin: string, slug: string) => `${origin}/${slug}/mcp`;
export const resourceMetadataUri = (origin: string, slug: string) => `${origin}${PATHS.protectedResource}/${slug}/mcp`;

/**
 * The Site slug a `resource` names, or null (`invalid_target`). It must be exactly `<origin>/<slug>/mcp` on this
 * origin: no query, fragment, user info or other path. A trailing slash is forgiven. There is no default resource,
 * because every Site is its own resource.
 */
export function resourceSlug(origin: string, supplied: string | undefined): string | null {
  if (!supplied || supplied.length > 1024 || supplied.includes('?') || supplied.includes('#')) return null;
  let url: URL;
  try { url = new URL(supplied); } catch { return null; }
  if (url.username || url.password || url.origin !== origin) return null;
  const slug = url.pathname.replace(/\/$/, '').match(/^\/([^/]+)\/mcp$/)?.[1];
  return slug && validSlug(slug) ? slug : null;
}

/** Absent or blank means read only. Write always comes with read. An unknown scope gives null (`invalid_scope`). */
export function parseScopes(scope: string | undefined): Scope[] | null {
  if (scope === undefined || scope.trim() === '') return [SCOPE_READ];
  const named = scope.split(' ').filter(Boolean);
  if (named.some(part => !(SCOPES as readonly string[]).includes(part))) return null;
  return named.includes(SCOPE_WRITE) ? [SCOPE_READ, SCOPE_WRITE] : [SCOPE_READ];
}

export function storedScopes(text: string): Scope[] {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return []; }
  return Array.isArray(parsed) ? SCOPES.filter(scope => parsed.includes(scope)) : [];
}

export const protectedResourceMetadata = (origin: string, slug: string, label: string) => ({
  resource: resourceUri(origin, slug),
  resource_name: label,
  authorization_servers: [origin],
  scopes_supported: [...SCOPES],
  bearer_methods_supported: ['header']
});

export const authorizationServerMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: origin + PATHS.authorize,
  token_endpoint: origin + PATHS.token,
  registration_endpoint: origin + PATHS.register,
  revocation_endpoint: origin + PATHS.revoke,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  revocation_endpoint_auth_methods_supported: ['none'],
  scopes_supported: [...SCOPES],
  authorization_response_iss_parameter_supported: true,
  client_id_metadata_document_supported: true
});

/** A quoted-string value: quotes, backslashes and control characters dropped. */
const quoted = (value: string) => `"${value.replace(/["\\\u0000-\u001f\u007f]/g, '').slice(0, 200)}"`;

/** RFC 6750 and RFC 9728 challenge for a request without a usable bearer token, or without the scope it needs. */
export function wwwAuthenticate(origin: string, slug: string, error?: 'invalid_token' | 'insufficient_scope'): string {
  const params = [`resource_metadata=${quoted(resourceMetadataUri(origin, slug))}`, `scope=${quoted(SCOPES.join(' '))}`];
  if (error) params.push(`error=${quoted(error)}`);
  return `Bearer ${params.join(', ')}`;
}
