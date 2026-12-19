import { peopleCopy, type Locale } from './copy.ts';
import { siteKey } from './controller.ts';
import type { FetchLike, Store } from './step.ts';

export type MemberRow = { id: string; email: string; role: 'owner' | 'employee' | 'it'; status: 'pending' | 'active' | 'expired'; lastEdit: string | null };
export interface PeopleState {
  members: MemberRow[]; email: string; busy: boolean; allowed: boolean; message: string;
  removing?: MemberRow; adding: boolean; shareLink: boolean; loadFailure: string;
}
export interface PeoplePorts { slug: string; locale: Locale; fetch: FetchLike; localStorage: Store; replace: (url: string) => void }

export const createPeopleController = (ports: PeoplePorts, update: (state: PeopleState) => void) => new PeopleController(ports, update);

class PeopleController {
  state: PeopleState;
  private token = '';
  private text: typeof peopleCopy[Locale];

  constructor(private ports: PeoplePorts, private update: (state: PeopleState) => void) {
    this.text = peopleCopy[ports.locale];
    this.state = { members: [], email: '', busy: true, allowed: false, message: this.text.loading, adding: false, shareLink: false, loadFailure: '' };
  }

  private emit(patch: Partial<PeopleState>) { this.state = { ...this.state, ...patch }; this.update(this.state); }
  private signIn() { this.ports.replace('/?site=' + encodeURIComponent(this.ports.slug) + '&to=people&lang=' + this.ports.locale); }

  private async request(method: 'GET' | 'POST' | 'DELETE' = 'GET', id = '') {
    const fallback = method === 'GET' ? this.text.loadFailed : this.text.failed;
    const response = await this.ports.fetch('/' + this.ports.slug + '/people/members' + (id ? '/' + encodeURIComponent(id) : ''), {
      method, headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json', 'X-Login-Language': this.ports.locale },
      ...(method === 'POST' ? { body: JSON.stringify({ email: this.state.email }) } : {})
    }).catch(() => { throw Error(fallback); });
    if (response.status === 401) { this.signIn(); throw Error(this.text.failed); }
    if (!response.ok) throw Error(response.status === 403 ? this.text.forbidden : response.status === 409 ? this.text.full : response.status === 429 ? this.text.rate : fallback);
    return response.json().catch(() => { throw Error(fallback); });
  }

  setEmail(email: string) { this.emit({ email }); }
  startAdd() { this.emit({ message: '', shareLink: false, loadFailure: '', removing: undefined, adding: true }); }
  cancelAdd() { this.emit({ adding: false }); }
  askRemove(member: MemberRow) { this.emit({ message: '', shareLink: false, loadFailure: '', adding: false, removing: member }); }
  cancelRemove() { this.emit({ removing: undefined }); }
  renew(address: string) { this.emit({ message: '', shareLink: false, loadFailure: '', removing: undefined, email: address, adding: true }); }

  async restore(): Promise<void> {
    try {
      try { this.token = JSON.parse(this.ports.localStorage.getItem(siteKey(this.ports.slug)) || 'null')?.token || ''; } catch { this.token = ''; }
      if (!this.token) { this.signIn(); return; }
      this.emit({ members: await this.request('GET') as MemberRow[], allowed: true, message: '' });
    } catch (error) {
      this.emit({ message: error instanceof Error && error.message === this.text.forbidden ? this.text.forbidden : this.text.loadFailed });
    } finally { this.emit({ busy: false }); }
  }

  async change(method: 'POST' | 'DELETE', id = ''): Promise<boolean> {
    if (this.state.busy) return false;
    this.emit({ message: '', shareLink: false, loadFailure: '', busy: true });
    let removed = false;
    try {
      const result = await this.request(method, id) as { outcome?: string; emailSent?: boolean; status?: string } | null;
      if (method === 'POST' && (!result?.outcome || !['added', 'renewed', 'unchanged'].includes(result.outcome))) throw Error(this.text.failed);
      const shareLink = method === 'POST' && result?.outcome !== 'unchanged' && result?.emailSent === false;
      const message = method === 'DELETE' ? this.text.done
        : result?.outcome === 'unchanged' ? (result.status === 'pending' ? this.text.pendingInvitation : this.text.unchanged)
          : result?.outcome === 'renewed' ? (shareLink ? this.text.renewedMail : this.text.renewed)
            : (shareLink ? this.text.mail : this.text.added);
      this.emit({ email: '', adding: false, removing: undefined, shareLink, message });
      removed = method === 'DELETE';
      try { this.emit({ members: await this.request('GET') as MemberRow[] }); }
      catch { this.emit({ loadFailure: this.text.loadFailed }); }
    } catch (error) { this.emit({ message: error instanceof Error ? error.message : this.text.failed }); }
    finally { this.emit({ busy: false }); }
    return removed;
  }
}
