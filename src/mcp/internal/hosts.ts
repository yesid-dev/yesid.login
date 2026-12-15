/**
 * Which redirect URIs an app may register (public `https`, RFC 8252 loopback `http`, or a native app scheme), how a
 * requested one matches a registered one, and which client ID metadata document URLs may be fetched (public DNS names
 * only, checked before any fetch).
 */
const MAX_URI_LENGTH = 1024;
const CONTROL_OR_SPACE = /[\u0000- \u007f-\u009f]/;
const SCHEME = /^([a-z][a-z0-9+.-]*):/;
const NATIVE_SCHEME = /^[a-z][a-z0-9+.-]*:/;
const BLOCKED_SCHEMES = new Set(['http', 'https', 'javascript', 'data', 'vbscript', 'file', 'blob', 'about', 'ftp', 'ws', 'wss']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const NON_PUBLIC_SUFFIXES = ['.localhost', '.local', '.internal', '.arpa'];
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** A name that resolves on the public internet: two labels or more, no local or reserved suffix, no numeric TLD. */
export function isPublicDnsName(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.') || !host.includes('.')) return false;
  if (NON_PUBLIC_SUFFIXES.some(suffix => host.endsWith(suffix))) return false;
  const labels = host.split('.');
  return labels.every(label => DNS_LABEL.test(label)) && !/^\d+$/.test(labels[labels.length - 1]);
}

function isPublicIpv4(hostname: string): boolean {
  const match = IPV4.exec(hostname);
  if (!match) return false;
  const [a, b, c] = match.slice(1, 4).map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if ((a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return false;
  if ((a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return false;
  return true;
}

/**
 * A redirect URI an app may register or use: at most 1024 characters, no control characters, spaces, fragment or user
 * info, and one of `https` on a public name or address, loopback `http`, or a lowercase native app scheme.
 */
export function isAllowedRedirectUri(uri: string): boolean {
  if (!uri || uri.length > MAX_URI_LENGTH || CONTROL_OR_SPACE.test(uri) || uri.includes('#')) return false;
  const scheme = SCHEME.exec(uri)?.[1];
  if (!scheme) return false;
  let url: URL;
  try { url = new URL(uri); } catch { return false; }
  if (url.username || url.password) return false;
  if (scheme === 'https') return isPublicDnsName(url.hostname) || isPublicIpv4(url.hostname);
  if (scheme === 'http') return LOOPBACK_HOSTS.has(url.hostname);
  return !BLOCKED_SCHEMES.has(scheme) && NATIVE_SCHEME.test(uri);
}

/**
 * Whether a URL points back to Login itself (exact host, any alternate port on a non-loopback Login hostname such as
 * Cloudflare's proxied HTTPS ports, or a native URI scheme matching Login's hostname).
 */
export function isOwnHost(url: URL, origin: string): boolean {
  try {
    const own = new URL(origin);
    if (url.host === own.host) return true;
    if (!LOOPBACK_HOSTS.has(own.hostname) && url.hostname.toLowerCase() === own.hostname) return true;
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol.slice(0, -1) === own.hostname) return true;
    return false;
  } catch { return true; }
}

function loopback(uri: string): URL | null {
  if (!uri.startsWith('http://') || !isAllowedRedirectUri(uri)) return null;
  try { const url = new URL(uri); return LOOPBACK_HOSTS.has(url.hostname) ? url : null; } catch { return null; }
}

/** The exact registered string, or (RFC 8252 section 7.3) a loopback URI that differs from a registered one only by port. */
export function matchesRegisteredRedirectUri(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  const want = loopback(requested);
  return !!want && registered.some(candidate => {
    const have = loopback(candidate);
    return !!have && have.hostname === want.hostname && have.pathname === want.pathname && have.search === want.search;
  });
}

/** An `https` client ID with a path is a client ID metadata document URL; anything else is a registered app. */
export function isMetadataDocumentUrl(clientId: string): boolean {
  if (!clientId.startsWith('https://')) return false;
  try { return new URL(clientId).pathname.length > 1; } catch { return false; }
}

/**
 * The metadata document URL to fetch, or null when fetching it could reach anything but a public web server: already
 * canonical, `https`, no user info, port or fragment, on a public DNS name (never an IP literal).
 */
export function safeMetadataDocumentUrl(clientId: string): URL | null {
  if (clientId.length > MAX_URI_LENGTH || CONTROL_OR_SPACE.test(clientId) || clientId.includes('#')) return null;
  let url: URL;
  try { url = new URL(clientId); } catch { return null; }
  if (url.href !== clientId || url.protocol !== 'https:' || url.username || url.password || url.port !== '') return null;
  if (url.hostname.startsWith('[') || IPV4.test(url.hostname) || !isPublicDnsName(url.hostname)) return null;
  return url.pathname.length > 1 ? url : null;
}

/**
 * The host shown on the consent screen and kept with the Connection. A self-registered app's own claims are never shown:
 * the host is where the code will actually be sent. A metadata document app's host was proven by fetching its document
 * over HTTPS; when its code goes elsewhere (a loopback or native app redirect), that destination is shown beside it.
 */
export function appHost(kind: 'dcr' | 'cimd', clientId: string, redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    const destination = url.protocol === 'https:' || url.protocol === 'http:' ? url.host : url.host ? `${url.protocol}//${url.host}` : url.protocol;
    if (kind !== 'cimd') return destination;
    const proven = new URL(clientId).host;
    return destination === proven ? proven : `${proven} (${destination})`;
  } catch { return ''; }
}
