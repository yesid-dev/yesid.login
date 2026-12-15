import { validSlug } from '../../src/shared.ts';
import type { FetchLike, Store } from '../step.ts';

/**
 * The consent screen behind `/oauth/authorize`. It needs the Member's session for the Site the request names, which the
 * sign-in app keeps under `login.session.<slug>`. Without one, it remembers the request for this tab only and sends the
 * person through sign-in, which comes back here (`afterSignIn`). The Worker checks everything again on every request.
 */
const RETURN_KEY = 'login.oauth';
const RETURN_MS = 15 * 60 * 1000;
const sessionKey = (slug: string) => 'login.session.' + slug;
interface Pending { slug: string; query: string; savedAt: number; returned: boolean }

function readPending(store: Store, now: number): Pending | undefined {
  try {
    const value = JSON.parse(store.getItem(RETURN_KEY) || 'null') as Partial<Pending> | null;
    if (value && typeof value.slug === 'string' && validSlug(value.slug) && typeof value.query === 'string' && value.query.length <= 4096
      && typeof value.savedAt === 'number' && value.savedAt <= now && now - value.savedAt < RETURN_MS && typeof value.returned === 'boolean') return value as Pending;
  } catch { /* Treated as absent. */ }
  return undefined;
}

/** Where sign-in goes after opening `path`: back to a consent request waiting for that Site, otherwise `path`. */
export function afterSignIn(store: Store, path: string, now = Date.now()): string {
  const pending = readPending(store, now);
  if (!pending || path !== `/${pending.slug}/`) return path;
  try { store.setItem(RETURN_KEY, JSON.stringify({ ...pending, returned: true })); } catch { /* The request is still in the URL below. */ }
  // Rebuilt from its parameters, so it can only ever be this origin's consent path.
  return '/oauth/authorize?' + new URLSearchParams(pending.query).toString();
}

/** The Site a request's `resource` names, when it is this origin's `/<slug>/mcp`. */
export function resourceSlug(resource: string | null, origin: string): string | undefined {
  if (!resource) return undefined;
  try {
    const url = new URL(resource);
    const slug = url.origin === origin && !url.search && !url.hash ? /^\/([^/]+)\/mcp\/?$/.exec(url.pathname)?.[1] : undefined;
    return slug && validSlug(slug) ? slug : undefined;
  } catch { return undefined; }
}

export type ConsentState =
  | { stage: 'loading' }
  | { stage: 'consent'; app: string; host: string; site: string; email: string; canWrite: boolean; busy: boolean; review: string; failed?: 'failed' | 'rate' | 'changed' }
  | { stage: 'leaving'; app: string }
  | { stage: 'stopped'; reason: 'invalid' | 'failed' | 'rate' | 'noAccess' | 'sessionEnded' };

export interface ConsentPorts {
  search: string; origin: string; locale: string; fetch: FetchLike; localStorage: Store; sessionStorage: Store;
  assign: (url: string) => void; replace: (url: string) => void; now?: () => number;
}

export const createConsentController = (ports: ConsentPorts, update: (state: ConsentState) => void) => new ConsentController(ports, update);

class ConsentController {
  state: ConsentState = { stage: 'loading' };
  private query: string; private slug?: string; private token = ''; private now: () => number;

  constructor(private ports: ConsentPorts, private update: (state: ConsentState) => void) {
    this.query = ports.search.replace(/^\?/, '');
    this.slug = resourceSlug(new URLSearchParams(this.query).get('resource'), ports.origin);
    this.now = ports.now ?? (() => Date.now());
  }

  private emit(state: ConsentState) { this.state = state; this.update(state); }
  private post(path: string, body: Record<string, unknown>) {
    const headers = { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json', 'X-Login-Language': this.ports.locale };
    return this.ports.fetch(path, { method: 'POST', headers, body: JSON.stringify({ query: this.query, ...body }) });
  }

  /** Sends the person through sign-in once; after a round trip that still ends signed out, they choose to try again. */
  signIn(force = false) {
    const pending = readPending(this.ports.sessionStorage, this.now());
    if (!force && pending && pending.slug === this.slug && pending.query === this.query && pending.returned) { this.emit({ stage: 'stopped', reason: 'sessionEnded' }); return; }
    try { this.ports.sessionStorage.setItem(RETURN_KEY, JSON.stringify({ slug: this.slug, query: this.query, savedAt: this.now(), returned: false })); }
    catch { /* Sign-in still works; the person returns to the app by hand. */ }
    this.ports.replace('/?site=' + encodeURIComponent(this.slug!));
  }

  private async answer(response: Response): Promise<boolean> {
    if (response.status === 401) { this.signIn(); return true; }
    if (response.status === 403) { this.emit({ stage: 'stopped', reason: 'noAccess' }); return true; }
    if (response.status === 400) { this.emit({ stage: 'stopped', reason: 'invalid' }); return true; }
    if (!response.ok) return false;
    const data = await response.json() as { redirect?: unknown };
    if (typeof data.redirect !== 'string') return false;
    this.emit({ stage: 'leaving', app: this.state.stage === 'consent' ? this.state.app : '' });
    try { this.ports.sessionStorage.removeItem(RETURN_KEY); } catch { /* Expires on its own. */ }
    this.ports.assign(data.redirect);
    return true;
  }

  async load(changed = false): Promise<void> {
    if (!this.slug) { this.emit({ stage: 'stopped', reason: 'invalid' }); return; }
    try { this.token = JSON.parse(this.ports.localStorage.getItem(sessionKey(this.slug)) || 'null')?.token || ''; } catch { this.token = ''; }
    if (!this.token) { this.signIn(); return; }
    this.emit({ stage: 'loading' });
    try {
      const response = await this.post('/oauth/authorize/request', {});
      if (response.status === 429) { this.emit({ stage: 'stopped', reason: 'rate' }); return; }
      if (response.ok) {
        const data = await response.clone().json() as { client?: { name?: unknown; host?: unknown }; site?: { label?: unknown }; scopes?: unknown; email?: unknown; review?: unknown };
        if (typeof data.client?.name === 'string' && typeof data.site?.label === 'string' && Array.isArray(data.scopes) && typeof data.review === 'string') {
          try { this.ports.sessionStorage.removeItem(RETURN_KEY); } catch { /* Expires on its own. */ }
          this.emit({
            stage: 'consent', app: data.client.name, host: typeof data.client.host === 'string' ? data.client.host : '', site: data.site.label,
            email: typeof data.email === 'string' ? data.email : '', canWrite: data.scopes.includes('content:write'), busy: false, review: data.review,
            ...(changed ? { failed: 'changed' as const } : {})
          });
          return;
        }
      }
      if (!await this.answer(response)) this.emit({ stage: 'stopped', reason: 'failed' });
    } catch { this.emit({ stage: 'stopped', reason: 'failed' }); }
  }

  async decide(approve: boolean, write: boolean): Promise<void> {
    if (this.state.stage !== 'consent' || this.state.busy) return;
    const current = this.state;
    this.emit({ ...current, busy: true, failed: undefined });
    try {
      const response = await this.post('/oauth/authorize/decision', { decision: approve ? 'approve' : 'deny', write: approve && write && current.canWrite, review: current.review });
      if (response.status === 429) { this.emit({ ...current, busy: false, failed: 'rate' }); return; }
      // The app's details changed since they were shown: show them again, and nothing is allowed until the person looks.
      if (response.status === 409) { await this.load(true); return; }
      if (await this.answer(response)) return;
    } catch { /* Reported below. */ }
    this.emit({ ...current, busy: false, failed: 'failed' });
  }
}
