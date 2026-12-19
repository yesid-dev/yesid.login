import { validSlug } from '../../src/shared.ts';
import type { FetchLike, Store } from '../step.ts';
import { connectionsCopy } from './copy.ts';
import type { Locale } from '../copy.ts';

export interface ConnectionRow { id: string; clientName: string; clientHost: string; scopes: string[]; createdAt: number; lastUsedAt: number | null }
export interface ConnectionsState { loaded: boolean; failed: boolean; busy?: string; rows: ConnectionRow[]; message: string }
export interface ConnectionsPorts { slug: string; locale: Locale; fetch: FetchLike; localStorage: Store }

/** The Site's Remote MCP endpoint URL on this origin, matching RFC 8707 `resource` (`<origin>/<slug>/mcp`). */
export function siteMcpUrl(origin: string, slug: string): string | undefined {
  if (!validSlug(slug)) return undefined;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    return `${url.origin}/${slug}/mcp`;
  } catch { return undefined; }
}

export const createConnectionsController = (ports: ConnectionsPorts, update: (state: ConnectionsState) => void) => new ConnectionsController(ports, update);

/**
 * Site settings' connected AI apps for the bound Site, each disconnected in one click. This section never leaves the
 * page: the Site settings controller owns the session and sends the person to sign in when it ends, so any failure
 * here, a 401 included, only shows this section's own message with Retry. The Worker stays the authority.
 */
class ConnectionsController {
  state: ConnectionsState = { loaded: false, failed: false, rows: [], message: '' };
  private text: typeof connectionsCopy[Locale];

  constructor(private ports: ConnectionsPorts, private update: (state: ConnectionsState) => void) { this.text = connectionsCopy[ports.locale]; }
  private emit(patch: Partial<ConnectionsState>) { this.state = { ...this.state, ...patch }; this.update(this.state); }
  private request(path: string, method = 'GET') {
    let token = '';
    try { token = JSON.parse(this.ports.localStorage.getItem('login.session.' + this.ports.slug) || 'null')?.token || ''; } catch { /* Treated as signed out. */ }
    if (!token) return Promise.resolve(new Response(null, { status: 401 }));
    return this.ports.fetch(path, { method, headers: { Authorization: 'Bearer ' + token } });
  }

  async load(): Promise<void> {
    this.emit({ failed: false, message: '' });
    try {
      const response = await this.request('/auth/connections');
      const rows = response.ok ? await response.json() as unknown : undefined;
      if (!Array.isArray(rows)) throw Error();
      this.emit({ loaded: true, failed: false, rows: rows as ConnectionRow[], message: '' });
    } catch { this.emit({ loaded: false, failed: true, message: this.text.loadFailed }); }
  }

  async disconnect(row: ConnectionRow): Promise<void> {
    if (this.state.busy) return;
    this.emit({ busy: row.id, message: '' });
    try {
      const response = await this.request('/auth/connections/' + encodeURIComponent(row.id), 'DELETE');
      // Already gone counts as done.
      if (!response.ok && response.status !== 404) throw Error();
      this.emit({ rows: this.state.rows.filter(item => item.id !== row.id), message: this.text.disconnected.replace('{name}', row.clientName) });
    } catch { this.emit({ message: this.text.revokeFailed }); }
    finally { this.emit({ busy: undefined }); }
  }
}
