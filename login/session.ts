import { validSlug } from '../src/shared.ts';
import type { Locale } from './copy.ts';
import type { FetchLike, Store } from './step.ts';

/** Whose session this browser keeps: one Site's, or the person-wide Account's. */
export type Scope = { site: string } | 'account';
/** The signed-in page to come back to after signing in again. Without one, a Site opens its Editor. */
export type ReturnTo = 'settings' | 'people' | 'account';
export const RETURN_PAGES: readonly ReturnTo[] = ['settings', 'people', 'account'];

/** The scope a page's Site slug names: none for a slug no Site can have, and Account when the page names no Site. */
export const scopeOf = (slug: string): Scope | undefined => slug === '' ? 'account' : validSlug(slug) ? { site: slug } : undefined;
/** `account` is a reserved slug, so it can never be a Site's key. */
export const sessionKey = (scope: Scope): string => 'login.session.' + (scope === 'account' ? 'account' : scope.site);

export function savedToken(store: Store, scope: Scope): string {
  try { const token: unknown = JSON.parse(store.getItem(sessionKey(scope)) || 'null')?.token; return typeof token === 'string' ? token : ''; }
  catch { return ''; }
}
/** Throws when the browser blocks storage. The Editor reads a Site's entry in this shape. */
export const saveToken = (store: Store, scope: Scope, token: string): void =>
  store.setItem(sessionKey(scope), JSON.stringify(scope === 'account' ? { token } : { backendName: 'github', token }));
export function forgetToken(store: Store, scope: Scope): void {
  try { store.removeItem(sessionKey(scope)); } catch { /* The server decides whether a session still works. */ }
}

export function signInAddress(scope: Scope | undefined, { returnTo, locale }: { returnTo?: ReturnTo; locale?: Locale } = {}): string {
  if (!scope) return '/';
  const query = new URLSearchParams(scope === 'account' ? { account: '1' } : { site: scope.site, ...(returnTo ? { to: returnTo } : {}) });
  if (locale) query.set('lang', locale);
  return '/?' + query.toString();
}

/** S-12: only a positive authoritative wait is shown, rounded up to minutes. */
export function retryMinutes(response: Response): number | undefined {
  const header = response.headers.get('X-Retry-After'), seconds = Number(header);
  return header !== null && header.trim() !== '' && Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.ceil(seconds / 60)) : undefined;
}

export interface SessionSite { slug: string; label: string; role?: string }
export type Restored =
  | { kind: 'ready'; id: string; email: string; sites: SessionSite[] }
  /** The page is on its way to sign-in. */
  | { kind: 'left' }
  | { kind: 'rate'; minutes?: number }
  | { kind: 'failed' };

export interface SessionPorts { fetch: FetchLike; localStorage: Store; replace: (url: string) => void; locale: Locale; theme?: () => 'light' | 'dark' }

/**
 * The signed-in Member's session on one page. It finds the saved token, sends requests with it, and knows that an ended
 * session means signing in again and coming back here. The Worker stays the authority on every request.
 */
export class MemberSession {
  private token = '';
  constructor(private ports: SessionPorts, readonly scope: Scope | undefined, private returnTo?: ReturnTo) {}

  get active(): boolean { return this.token !== ''; }
  /** Reads the saved token without leaving the page. */
  open(): boolean { this.token = this.scope ? savedToken(this.ports.localStorage, this.scope) : ''; return this.active; }
  signIn(): void { this.ports.replace(signInAddress(this.scope, { returnTo: this.returnTo, locale: this.ports.locale })); }
  forget(): void { this.token = ''; if (this.scope) forgetToken(this.ports.localStorage, this.scope); }
  authorization(): Record<string, string> { return { Authorization: 'Bearer ' + this.token }; }

  /** One request with the session, in the person's language and theme. The reply is the caller's to read. */
  request(path: string, { method = 'GET', body, headers }: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
    return this.ports.fetch(path, {
      method,
      headers: {
        ...this.authorization(), 'X-Login-Language': this.ports.locale, ...(this.ports.theme ? { 'X-Login-Theme': this.ports.theme() } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  }

  /** The same, but an ended session goes to sign-in and answers `ended`. */
  async send(path: string, options?: Parameters<MemberSession['request']>[1]): Promise<Response | 'ended'> {
    const response = await this.request(path, options);
    if (response.status !== 401) return response;
    this.signIn();
    return 'ended';
  }

  /** Opens the saved session and asks the Worker who it is and which Sites it reaches. */
  async restore(): Promise<Restored> {
    if (!this.open()) { this.signIn(); return { kind: 'left' }; }
    try {
      const response = await this.request('/auth/session');
      if (response.status === 401 || response.status === 403) { this.signIn(); return { kind: 'left' }; }
      if (response.status === 429) return { kind: 'rate', minutes: retryMinutes(response) };
      if (!response.ok) return { kind: 'failed' };
      const data = await response.json() as { id?: unknown; email?: unknown; sites?: unknown } | null;
      if (typeof data?.id !== 'string' || typeof data.email !== 'string' || !Array.isArray(data.sites)) return { kind: 'failed' };
      const sites = data.sites.flatMap((item: { slug?: unknown; label?: unknown; role?: unknown } | null): SessionSite[] =>
        typeof item?.slug === 'string' && validSlug(item.slug)
          ? [{ slug: item.slug, label: typeof item.label === 'string' && item.label ? item.label : item.slug, ...(typeof item.role === 'string' ? { role: item.role } : {}) }] : []);
      const { scope } = this;
      if (!sites.length || (typeof scope === 'object' && !sites.some(site => site.slug === scope.site))) { this.signIn(); return { kind: 'left' }; }
      return { kind: 'ready', id: data.id, email: data.email, sites };
    } catch { return { kind: 'failed' }; }
  }
}

/** Owners and IT manage a Site's Employees. */
export const managesPeople = (site: SessionSite | undefined): boolean => site?.role === 'owner' || site?.role === 'it';
