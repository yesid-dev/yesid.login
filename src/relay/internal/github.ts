import type { Env } from '../../env.ts';
import { alertFailure } from '../../mail/index.ts';
import type { RelaySite } from './content.ts';

const GITHUB_API = 'https://api.github.com';
const API_HEADERS = { 'User-Agent': 'yesid-login', 'X-GitHub-Api-Version': '2022-11-28' };
/** Refresh five minutes before GitHub's one-hour expiry, so a token never dies mid-request. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

const base64Url = (data: ArrayBuffer | Uint8Array | string): string => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return [0x80 | bytes.length, ...bytes];
}

/** GitHub issues PKCS#1 keys, but Web Crypto only imports PKCS#8, so the key gets wrapped. */
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
  const version = [0x02, 0x01, 0x00], rsaAlgorithm = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const octetString = [0x04, ...derLength(pkcs1.length)];
  return Uint8Array.from([0x30, ...derLength(version.length + rsaAlgorithm.length + octetString.length + pkcs1.length), ...version, ...rsaAlgorithm, ...octetString, ...pkcs1]);
}

let cachedPem = '', cachedPrivateKey: Promise<CryptoKey> | undefined;
async function importPrivateKey(pem: string): Promise<CryptoKey> {
  if (pem === cachedPem && cachedPrivateKey) return cachedPrivateKey;
  const match = pem.match(/-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (RSA )?PRIVATE KEY-----/);
  if (!match) throw new Error('The GitHub App private key is not a PEM private key');
  const der = Uint8Array.from(atob(match[2].replace(/\s/g, '')), char => char.charCodeAt(0));
  const imported = crypto.subtle.importKey('pkcs8', match[1] ? pkcs1ToPkcs8(der) : der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  cachedPem = pem; cachedPrivateKey = imported;
  try { return await imported; }
  catch (error) { if (cachedPrivateKey === imported) { cachedPem = ''; cachedPrivateKey = undefined; } throw error; }
}

/** A ten-minute JWT identifying the App, with the clock allowance GitHub recommends. */
export async function appJwt(appId: string, pem: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await importPrivateKey(pem);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: appId }));
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${base64Url(signature)}`;
}

/** Where a GitHub request runs: the Site it is for, and the Worker's context for work that outlives the reply. */
export interface SiteRun { env: Env; ctx: ExecutionContext; site: RelaySite }
type Permissions = Readonly<Record<string, 'read' | 'write'>>;
/** The Content file token: file contents and metadata, nothing else. */
const CONTENT_PERMISSIONS: Permissions = { contents: 'write', metadata: 'read' };
const MAX_CACHED_TOKENS = 200;
const cache = new Map<string, { token: string; expiresAt: number }>();
const inFlight = new Map<string, Promise<string>>();

/** Each repository keeps its own token per set of permissions, so one Client's request can never reuse another's. */
export const tokenCacheKey = ({ installationId, repo }: { installationId: string; repo: string }, permissions: Permissions = CONTENT_PERMISSIONS) =>
  JSON.stringify([installationId, repo, permissions]);

/** A token limited to one repository and to exactly these permissions, for about an hour. */
export async function installationToken({ env, site }: SiteRun, permissions: Permissions = CONTENT_PERMISSIONS): Promise<string> {
  const key = tokenCacheKey({ installationId: site.installation_id, repo: site.repo }, permissions), cached = cache.get(key);
  if (cached && cached.expiresAt - REFRESH_MARGIN_MS > Date.now()) return cached.token;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = (async () => {
    const response = await fetch(`${GITHUB_API}/app/installations/${site.installation_id}/access_tokens`, {
      method: 'POST',
      headers: { ...API_HEADERS, Accept: 'application/vnd.github+json', Authorization: `Bearer ${await appJwt(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY)}` },
      body: JSON.stringify({ repositories: [site.repo], permissions })
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`GitHub refused an installation token: ${response.status}`); }
    const { token, expires_at: expiresAt } = (await response.json()) as { token: string; expires_at: string };
    if (cache.size >= MAX_CACHED_TOKENS) cache.delete(cache.keys().next().value!);
    cache.set(key, { token, expiresAt: Date.parse(expiresAt) });
    return token;
  })();
  inFlight.set(key, request);
  try { return await request; }
  finally { if (inFlight.get(key) === request) inFlight.delete(key); }
}

/** Every Site shares one App installation, so one hourly budget: warn the Operator before Clients notice. */
const RATE_FLOOR = 0.1;
function watchRate(response: Response, { env, ctx }: SiteRun): void {
  const limit = Number(response.headers.get('x-ratelimit-limit')), remaining = response.headers.get('x-ratelimit-remaining');
  if (limit > 0 && remaining !== null && Number(remaining) < limit * RATE_FLOOR) ctx.waitUntil(alertFailure(env, 'github-rate'));
}

/**
 * Sends a checked request to GitHub with the Site's own token, which the browser never sees, and watches the shared
 * rate budget. Every GitHub request Login makes for a Site goes through here.
 */
export async function send(run: SiteRun, path: string, init: RequestInit, permissions: Permissions = CONTENT_PERMISSIONS): Promise<Response> {
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(API_HEADERS)) headers.set(name, value);
  headers.set('Authorization', `Bearer ${await installationToken(run, permissions)}`);
  const response = await fetch(`${GITHUB_API}${path}`, { ...init, headers });
  watchRate(response, run);
  return response;
}

export const withPushPermission = (repository: Record<string, unknown>): Record<string, unknown> => ({
  ...repository, permissions: { ...(repository.permissions as object), push: true }
});

export interface Member { id: string; name: string; email: string }

/** What Sveltia reads from `/user`, for a Member who has no GitHub account. */
export const editorProfile = (member: Member) => ({
  id: member.id, login: member.id, name: member.name, email: member.email, avatar_url: null, html_url: null, bot: false
});
