/**
 * The apps that may ask a Member for access: RFC 7591 dynamic client registration (`dcr_<hex>` ids, idle for 90 days
 * at most) and client ID metadata documents (an `https` client id whose JSON document is fetched, checked and cached for
 * an hour). Every app is a public client (`token_endpoint_auth_method` `none`) bound to PKCE.
 */
import { readBounded } from './secrets.ts';
import { isAllowedRedirectUri, isMetadataDocumentUrl, isOwnHost, isPublicDnsName, safeMetadataDocumentUrl } from './hosts.ts';

const DAY = 24 * 60 * 60;
const DCR_IDLE_SECONDS = 90 * DAY;
const CIMD_CACHE_SECONDS = 60 * 60;
const CIMD_TIMEOUT_MS = 4000;
const CIMD_MAX_BYTES = 16 * 1024;
const MAX_CLIENT_ID = 1024;
const MAX_NAME = 120;
const MAX_REDIRECT_URIS = 10;
const GRANT_TYPES = ['authorization_code', 'refresh_token'];
const RESPONSE_TYPES = ['code'];
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const JSON_TYPE = /^application\/(?:[a-z0-9.+-]+\+)?json\s*(?:;|$)/i;

export interface OAuthClient { clientId: string; kind: 'dcr' | 'cimd'; clientName: string; redirectUris: string[] }
interface ClientRow { client_id: string; kind: 'dcr' | 'cimd'; client_name: string; redirect_uris: string; updated_at: number }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');

/**
 * Dynamic registration requests a single auth method (`none`). A shared CIMD document (such as ChatGPT's) may list a
 * preferred method like `private_key_jwt` while also advertising `none` in `token_endpoint_auth_methods_supported`.
 */
function supportsPublicClient(doc: Record<string, unknown>, isCimd: boolean): boolean {
  if (doc.token_endpoint_auth_method === undefined || doc.token_endpoint_auth_method === 'none') return true;
  return isCimd && isStringArray(doc.token_endpoint_auth_methods_supported) && doc.token_endpoint_auth_methods_supported.includes('none');
}

/**
 * Dynamic registration may ask only for grants this server issues. A shared CIMD document describes capabilities across
 * many servers, so extra grants (such as `jwt-bearer`) are ignored as long as `authorization_code` is supported.
 */
function supportsGrantTypes(value: unknown, isCimd: boolean): boolean {
  if (value === undefined) return true;
  if (!isStringArray(value)) return false;
  return isCimd ? value.includes('authorization_code') : value.every(item => GRANT_TYPES.includes(item));
}

function supportsResponseTypes(value: unknown, isCimd: boolean): boolean {
  if (value === undefined) return true;
  if (!isStringArray(value)) return false;
  return isCimd ? value.includes('code') : value.every(item => RESPONSE_TYPES.includes(item));
}

function toClient(row: ClientRow): OAuthClient {
  let uris: unknown;
  try { uris = JSON.parse(row.redirect_uris); } catch { uris = []; }
  return { clientId: row.client_id, kind: row.kind, clientName: row.client_name, redirectUris: Array.isArray(uris) ? uris.filter((uri): uri is string => typeof uri === 'string') : [] };
}

/**
 * A redirect URI this app may use: allowed in general, never on Login's own host or hostname, and for a metadata
 * document app an `https` redirect stays on the host that served the document, so a document on a shared host cannot
 * send codes elsewhere. Loopback and native app redirects stay possible; the consent screen then shows where the code goes.
 */
function redirectAllowed(uri: unknown, origin: string, documentHost?: string): boolean {
  if (typeof uri !== 'string' || !isAllowedRedirectUri(uri)) return false;
  let url: URL;
  try { url = new URL(uri); } catch { return false; }
  if (isOwnHost(url, origin)) return false;
  return !documentHost || url.protocol !== 'https:' || url.host === documentHost;
}

/** The metadata both registration paths read (RFC 7591 section 2). `client_uri` is never shown, so it is not kept. */
function checkMetadata(doc: Record<string, unknown>, origin: string, documentHost?: string): { ok: true; name: string; redirectUris: string[] } | { ok: false; error: string; field: string } {
  const isCimd = documentHost !== undefined;
  const name = typeof doc.client_name === 'string' ? doc.client_name.trim() : '';
  if (!name || name.length > MAX_NAME || CONTROL.test(name)) return { ok: false, error: 'invalid_client_metadata', field: 'client_name' };
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > MAX_REDIRECT_URIS || !uris.every(uri => redirectAllowed(uri, origin, documentHost))) {
    return { ok: false, error: 'invalid_redirect_uri', field: 'redirect_uris' };
  }
  if (!supportsPublicClient(doc, isCimd)) return { ok: false, error: 'invalid_client_metadata', field: 'token_endpoint_auth_method' };
  if (!supportsGrantTypes(doc.grant_types, isCimd)) return { ok: false, error: 'invalid_client_metadata', field: 'grant_types' };
  if (!supportsResponseTypes(doc.response_types, isCimd)) return { ok: false, error: 'invalid_client_metadata', field: 'response_types' };
  if (doc.client_uri !== undefined && doc.client_uri !== null) {
    let fine = false;
    try { const url = new URL(String(doc.client_uri)); fine = url.protocol === 'https:' && !url.username && !url.password && isPublicDnsName(url.hostname); } catch { /* refused below */ }
    if (!fine) return { ok: false, error: 'invalid_client_metadata', field: 'client_uri' };
  }
  return { ok: true, name, redirectUris: [...new Set(uris as string[])] };
}

/** RFC 7591 registration from the parsed JSON body. */
export async function registerClient(db: D1Database, metadata: unknown, now: number, origin: string) {
  if (!isRecord(metadata)) return { ok: false as const, error: 'invalid_client_metadata', description: 'body must be a JSON object' };
  const checked = checkMetadata(metadata, origin);
  if (!checked.ok) return { ok: false as const, error: checked.error, description: `invalid ${checked.field}` };
  const clientId = 'dcr_' + [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await db.prepare(`INSERT INTO mcp_client (client_id, kind, client_name, redirect_uris, created_at, updated_at, expires_at)
    VALUES (?1, 'dcr', ?2, ?3, ?4, ?4, ?5)`).bind(clientId, checked.name, JSON.stringify(checked.redirectUris), now, now + DCR_IDLE_SECONDS).run();
  return {
    ok: true as const,
    response: {
      client_id: clientId, client_id_issued_at: now, client_name: checked.name, redirect_uris: checked.redirectUris,
      grant_types: GRANT_TYPES, response_types: RESPONSE_TYPES, token_endpoint_auth_method: 'none'
    }
  };
}

/** A registered app's idle expiry moves forward at most once a day, when it refreshes. */
export const touchClient = (db: D1Database, clientId: string, now: number) =>
  db.prepare(`UPDATE mcp_client SET updated_at = ?1, expires_at = ?2 WHERE client_id = ?3 AND kind = 'dcr' AND updated_at <= ?4`)
    .bind(now, now + DCR_IDLE_SECONDS, clientId, now - DAY);

/**
 * The app a `client_id` names: a registered app that has not expired, or a metadata document app, from the cache while
 * it is fresh and otherwise fetched (only from a public `https` host, checked first, redirects refused) and cached again.
 */
export async function resolveClient(db: D1Database, clientId: string, now: number, fetchFn: typeof fetch, origin: string): Promise<OAuthClient | null> {
  if (!clientId || clientId.length > MAX_CLIENT_ID) return null;
  if (!isMetadataDocumentUrl(clientId)) {
    const row = await db.prepare(`SELECT client_id, kind, client_name, redirect_uris, updated_at FROM mcp_client
      WHERE client_id = ?1 AND kind = 'dcr' AND expires_at > ?2`).bind(clientId, now).first<ClientRow>();
    return row ? toClient(row) : null;
  }
  const cached = await db.prepare(`SELECT client_id, kind, client_name, redirect_uris, updated_at FROM mcp_client
    WHERE client_id = ?1 AND kind = 'cimd' AND expires_at > ?2`).bind(clientId, now).first<ClientRow>();
  if (cached) return toClient(cached);
  const url = safeMetadataDocumentUrl(clientId);
  // Login never fetches from itself.
  if (!url || isOwnHost(url, origin)) return null;
  let doc: unknown;
  try {
    // Workers refuse `redirect: 'error'`; `manual` plus the 200-only rule refuses every redirect the same way.
    const response = await fetchFn(new Request(url.href, { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(CIMD_TIMEOUT_MS) }));
    if (response.status !== 200 || !JSON_TYPE.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel(); return null; }
    const text = await readBounded(response, CIMD_MAX_BYTES);
    if (text === null) return null;
    doc = JSON.parse(text);
  } catch { return null; }
  if (!isRecord(doc) || doc.client_id !== clientId) return null;
  const checked = checkMetadata(doc, origin, url.host);
  if (!checked.ok) return null;
  await db.prepare(`INSERT INTO mcp_client (client_id, kind, client_name, redirect_uris, created_at, updated_at, expires_at)
    VALUES (?1, 'cimd', ?2, ?3, ?4, ?4, ?5)
    ON CONFLICT (client_id) DO UPDATE SET client_name = excluded.client_name, redirect_uris = excluded.redirect_uris,
      updated_at = excluded.updated_at, expires_at = excluded.expires_at WHERE mcp_client.kind = 'cimd'`)
    .bind(clientId, checked.name, JSON.stringify(checked.redirectUris), now, now + CIMD_CACHE_SECONDS).run();
  return { clientId, kind: 'cimd', clientName: checked.name, redirectUris: checked.redirectUris };
}
