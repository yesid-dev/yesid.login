import type { FetchLike, Store } from '../step.ts';
import { connectionsCopy } from './copy.ts';
import type { Locale } from '../copy.ts';

export interface ConnectionRow { id: string; clientName: string; clientHost: string; scopes: string[]; createdAt: number; lastUsedAt: number | null }
export interface ConnectionsState { loaded: boolean; failed: boolean; busy?: string; rows: ConnectionRow[]; message: string }
export interface ConnectionsPorts { slug: string; locale: Locale; fetch: FetchLike; localStorage: Store; replace: (url: string) => void }

export const createConnectionsController = (ports: ConnectionsPorts, update: (state: ConnectionsState) => void) => new ConnectionsController(ports, update);

/** Account's connected AI apps for the bound Site, each disconnected in one click. The Worker stays the authority. */
class ConnectionsController {
  state: ConnectionsState = { loaded: false, failed: false, rows: [], message: '' };
  private token = '';
  private text: typeof connectionsCopy[Locale];

  constructor(private ports: ConnectionsPorts, private update: (state: ConnectionsState) => void) { this.text = connectionsCopy[ports.locale]; }
  private emit(patch: Partial<ConnectionsState>) { this.state = { ...this.state, ...patch }; this.update(this.state); }
  private signIn() { this.ports.replace('/?site=' + encodeURIComponent(this.ports.slug)); }
  private request(path: string, method = 'GET') { return this.ports.fetch(path, { method, headers: { Authorization: 'Bearer ' + this.token } }); }

  async load(): Promise<void> {
    try { this.token = JSON.parse(this.ports.localStorage.getItem('login.session.' + this.ports.slug) || 'null')?.token || ''; } catch { this.token = ''; }
    if (!this.token) { this.signIn(); return; }
    try {
      const response = await this.request('/auth/connections');
      if (response.status === 401) { this.signIn(); return; }
      const rows = response.ok ? await response.json() as unknown : undefined;
      if (!Array.isArray(rows)) throw Error();
      this.emit({ loaded: true, failed: false, rows: rows as ConnectionRow[], message: '' });
    } catch { this.emit({ failed: true, message: this.text.loadFailed }); }
  }

  async disconnect(row: ConnectionRow): Promise<void> {
    if (this.state.busy) return;
    this.emit({ busy: row.id, message: '' });
    try {
      const response = await this.request('/auth/connections/' + encodeURIComponent(row.id), 'DELETE');
      if (response.status === 401) { this.signIn(); return; }
      // Already gone counts as done.
      if (!response.ok && response.status !== 404) throw Error();
      this.emit({ rows: this.state.rows.filter(item => item.id !== row.id), message: this.text.disconnected.replace('{name}', row.clientName) });
    } catch { this.emit({ message: this.text.revokeFailed }); }
    finally { this.emit({ busy: undefined }); }
  }
}
