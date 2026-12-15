import { accountCopy, copy, throttleMessage, type Locale } from './copy.ts';
import { retryMinutes, siteKey, validTarget } from './controller.ts';
import { addPasskey, type WebAuthnPort } from './passkey.ts';
import { normalizeCode, type FetchLike, type Store } from './step.ts';

export interface PasskeyRow { id: string; name: string | null; createdAt: string | number | null; backedUp: boolean }
type Pending = { kind: 'add' } | { kind: 'remove'; id: string };
export interface SecurityState {
  loaded: boolean; failed: boolean; busy: boolean; adding: boolean; email: string; passkeys: PasskeyRow[];
  /** Asking the person to confirm it is them before `pending` runs. */
  confirm?: { stage: 'send' | 'code'; pending: Pending; fieldMessage: string; codeAttempt: number };
  message: string;
}
export interface SecurityPorts {
  slug: string; locale: Locale; theme: () => 'light' | 'dark'; fetch: FetchLike; webAuthn: WebAuthnPort; supported: boolean;
  localStorage: Store; replace: (url: string) => void; now?: () => number;
}

export const createSecurityController = (ports: SecurityPorts, update: (state: SecurityState) => void) => new SecurityController(ports, update);

/**
 * The passkeys part of Account. Every change needs a recent confirmation: a code sent to the current address opens a
 * ten-minute window on the server, which stays the authority (a refused change asks for a confirmation again).
 */
class SecurityController {
  state: SecurityState = { loaded: false, failed: false, busy: false, adding: false, email: '', passkeys: [], message: '' };
  private token = ''; private confirmedUntil = 0;
  private now: () => number; private text: typeof accountCopy[Locale]; private common: typeof copy[Locale];

  constructor(private ports: SecurityPorts, private update: (state: SecurityState) => void) {
    this.now = ports.now ?? (() => Date.now());
    this.text = accountCopy[ports.locale]; this.common = copy[ports.locale];
  }

  private emit(patch: Partial<SecurityState>) { this.state = { ...this.state, ...patch }; this.update(this.state); }
  private headers(extra: Record<string, string> = {}) { return { Authorization: 'Bearer ' + this.token, ...extra }; }
  private signIn() { this.ports.replace(validTarget(this.ports.slug) ? '/?site=' + encodeURIComponent(this.ports.slug) : '/'); }

  async load(): Promise<void> {
    try { this.token = JSON.parse(this.ports.localStorage.getItem(siteKey(this.ports.slug)) || 'null')?.token || ''; } catch { this.token = ''; }
    if (!this.token || !validTarget(this.ports.slug)) { this.emit({ failed: true }); return; }
    try {
      const response = await this.ports.fetch('/auth/security', { headers: this.headers() });
      if (response.status === 401) { this.signIn(); return; }
      if (!response.ok) throw Error();
      const data = await response.json() as { email?: unknown; confirmedFor?: unknown; passkeys?: unknown };
      if (typeof data.email !== 'string' || !Array.isArray(data.passkeys)) throw Error();
      this.confirmedUntil = typeof data.confirmedFor === 'number' && data.confirmedFor > 0 ? this.now() + data.confirmedFor * 1000 : 0;
      this.emit({ loaded: true, failed: false, email: data.email, passkeys: data.passkeys as PasskeyRow[] });
    } catch { this.emit({ failed: true, message: this.text.loadFailed }); }
  }

  add() { return this.run({ kind: 'add' }); }
  remove(id: string) { return this.run({ kind: 'remove', id }); }
  cancel() { if (!this.state.busy) this.emit({ confirm: undefined, message: '' }); }

  private async run(pending: Pending): Promise<void> {
    if (this.state.busy || !this.state.loaded) return;
    if (pending.kind === 'add' && !this.ports.supported) { this.emit({ message: this.text.passkeyUnsupported }); return; }
    if (this.now() >= this.confirmedUntil) { this.emit({ confirm: { stage: 'send', pending, fieldMessage: '', codeAttempt: 0 }, message: '' }); return; }
    this.emit({ busy: true, adding: pending.kind === 'add', message: '' });
    try { await this.perform(pending); } finally { this.emit({ busy: false, adding: false }); }
  }

  private async perform(pending: Pending): Promise<void> {
    if (pending.kind === 'add') {
      const outcome = await addPasskey(this.ports.fetch, this.ports.webAuthn, this.token, this.ports.locale);
      if (outcome === 'signIn') { this.signIn(); return; }
      if (outcome === 'confirm') { this.confirmedUntil = 0; this.emit({ confirm: { stage: 'send', pending, fieldMessage: '', codeAttempt: 0 } }); return; }
      if (outcome === 'cancelled') return;
      if (outcome === 'added') { await this.refresh(); this.emit({ message: this.text.passkeyAdded }); return; }
      this.emit({ message: outcome === 'limit' ? this.text.passkeyLimit : outcome === 'rate' ? this.common.rate : this.text.passkeyFailed });
      return;
    }
    let response: Response;
    try { response = await this.ports.fetch('/auth/security/passkeys/' + encodeURIComponent(pending.id), { method: 'DELETE', headers: this.headers() }); }
    catch { this.emit({ message: this.text.removeFailed }); return; }
    if (response.status === 401) { this.signIn(); return; }
    if (response.status === 403) { this.confirmedUntil = 0; this.emit({ confirm: { stage: 'send', pending, fieldMessage: '', codeAttempt: 0 } }); return; }
    if (!response.ok && response.status !== 404) { this.emit({ message: this.text.removeFailed }); return; }
    await this.refresh();
    this.emit({ message: this.text.passkeyRemoved });
  }

  private async refresh() {
    try {
      const response = await this.ports.fetch('/auth/security', { headers: this.headers() });
      if (!response.ok) return;
      const data = await response.json() as { passkeys?: unknown };
      if (Array.isArray(data.passkeys)) this.emit({ passkeys: data.passkeys as PasskeyRow[] });
    } catch { /* The change stands; the list refreshes on the next load. */ }
  }

  /** Sends a code to the current address, worded as a security code. It shares Account's hourly budget. */
  async sendCode(): Promise<boolean> {
    const confirm = this.state.confirm;
    if (this.state.busy || !confirm) return false;
    this.emit({ busy: true, message: '', confirm: { ...confirm, fieldMessage: '' } });
    try {
      const response = await this.ports.fetch('/auth/api/email-otp/send-verification-otp', {
        method: 'POST', body: JSON.stringify({ type: 'email-verification' }),
        headers: this.headers({ 'Content-Type': 'application/json', 'X-Login-Purpose': 'security', 'X-Login-Language': this.ports.locale, 'X-Login-Theme': this.ports.theme() })
      });
      if (response.status === 401) { this.signIn(); return false; }
      if (response.status === 429) { this.emit({ message: throttleMessage(this.ports.locale, retryMinutes(response)) }); return false; }
      if (!response.ok) throw Error();
      this.emit({ confirm: { ...confirm, stage: 'code', fieldMessage: '' }, message: this.text.confirmSent.replace('{email}', this.state.email) });
      return true;
    } catch { this.emit({ message: this.text.sendFailed }); return false; }
    finally { this.emit({ busy: false }); }
  }

  /** Checks the code, then carries on with what the person asked for. */
  async confirmCode(code: string): Promise<'invalid' | 'confirmed' | 'none'> {
    const confirm = this.state.confirm;
    if (this.state.busy || !confirm || confirm.stage !== 'code') return 'none';
    const normalized = normalizeCode(code), codeAttempt = confirm.codeAttempt + 1;
    if (!normalized) { this.emit({ confirm: { ...confirm, codeAttempt, fieldMessage: this.common.format } }); return 'invalid'; }
    this.emit({ busy: true, message: '' });
    let response: Response;
    try {
      response = await this.ports.fetch('/auth/security/confirm', { method: 'POST', body: JSON.stringify({ code: normalized }), headers: this.headers({ 'Content-Type': 'application/json' }) });
    } catch { this.emit({ busy: false, message: this.common.checkError }); return 'none'; }
    if (response.status === 401) { this.emit({ busy: false }); this.signIn(); return 'none'; }
    if (response.status === 429) { this.emit({ busy: false, message: throttleMessage(this.ports.locale, retryMinutes(response)) }); return 'none'; }
    if (response.status === 400) { this.emit({ busy: false, confirm: { ...confirm, codeAttempt, fieldMessage: this.common.invalid } }); return 'invalid'; }
    if (!response.ok) { this.emit({ busy: false, message: this.common.checkError }); return 'none'; }
    const data = await response.json().catch(() => null) as { confirmedFor?: unknown } | null;
    this.confirmedUntil = this.now() + (typeof data?.confirmedFor === 'number' ? data.confirmedFor : 600) * 1000;
    this.emit({ confirm: undefined, message: this.text.confirmed, adding: confirm.pending.kind === 'add' });
    try { await this.perform(confirm.pending); } finally { this.emit({ busy: false, adding: false }); }
    return 'confirmed';
  }
}
