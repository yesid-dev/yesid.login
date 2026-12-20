import { normalizePhone } from '../src/phone.ts';
import { accountCopy, copy, throttleMessage, type Locale } from './copy.ts';
import { ACCOUNT_KEY, retryMinutes, siteKey, validTarget } from './controller.ts';
import { addPasskey, type WebAuthnPort } from './passkey.ts';
import { normalizeCode, type FetchLike, type Store } from './step.ts';

export interface PasskeyRow { id: string; name: string | null; createdAt: string | number | null; backedUp: boolean }
export type TwoStep = 'off' | 'pending' | 'on';
type Pending =
  | { kind: 'add' } | { kind: 'remove'; id: string }
  | { kind: 'twoStepStart' } | { kind: 'twoStepOff' } | { kind: 'recovery' }
  | { kind: 'password'; password: string } | { kind: 'passwordRemove' }
  | { kind: 'phoneSend'; phone: string } | { kind: 'phoneConfirm'; code: string } | { kind: 'phoneRemove' };
export interface SecurityState {
  loaded: boolean; failed: boolean; busy: boolean; adding: boolean; email: string; passkeys: PasskeyRow[];
  twoStep: TwoStep; recoveryLeft: number; password: boolean; sms: boolean; phone: string | null;
  /** Asking the person to confirm it is them before `pending` runs. With two-step on, the app code confirms. */
  confirm?: { stage: 'send' | 'code'; pending: Pending; fieldMessage: string; codeAttempt: number };
  /** Two-step setup in progress: the secret to scan, then the recovery codes shown once. */
  setup?: { secret: string; uri: string; fieldMessage: string; codeAttempt: number };
  recoveryCodes?: string[];
  /** Pending SMS phone enrollment waiting for its 6-digit confirmation code. */
  phoneSetup?: { fieldMessage: string; codeAttempt: number };
  phoneMessage: string;
  passwordMessage: string;
  message: string;
}
export interface SecurityPorts {
  slug: string; locale: Locale; theme: () => 'light' | 'dark'; fetch: FetchLike; webAuthn: WebAuthnPort; supported: boolean;
  localStorage: Store; replace: (url: string) => void; now?: () => number;
}

export const createSecurityController = (ports: SecurityPorts, update: (state: SecurityState) => void) => new SecurityController(ports, update);

/**
 * Account's sign-in methods. Every change needs a recent confirmation: a code sent to the current address, or with
 * two-step verification on a code from the app, opens a ten-minute window on the server, which stays the authority
 * (a refused change asks for a confirmation again).
 */
class SecurityController {
  state: SecurityState = { loaded: false, failed: false, busy: false, adding: false, email: '', passkeys: [], twoStep: 'off', recoveryLeft: 0, password: false, sms: false, phone: null, phoneMessage: '', passwordMessage: '', message: '' };
  private token = ''; private confirmedUntil = 0;
  private now: () => number; private text: typeof accountCopy[Locale]; private common: typeof copy[Locale];

  constructor(private ports: SecurityPorts, private update: (state: SecurityState) => void) {
    this.now = ports.now ?? (() => Date.now());
    this.text = accountCopy[ports.locale]; this.common = copy[ports.locale];
  }

  private emit(patch: Partial<SecurityState>) { this.state = { ...this.state, ...patch }; this.update(this.state); }
  private headers(extra: Record<string, string> = {}) { return { Authorization: 'Bearer ' + this.token, ...extra }; }
  private signIn() { this.ports.replace(validTarget(this.ports.slug) ? '/?site=' + encodeURIComponent(this.ports.slug) : this.ports.slug === '' ? '/?account=1&lang=' + this.ports.locale : '/'); }
  private ask(pending: Pending) {
    this.confirmedUntil = 0;
    // With two-step on, the mailbox alone cannot confirm, so the app code is asked for straight away.
    this.emit({ confirm: { stage: this.state.twoStep === 'on' ? 'code' : 'send', pending, fieldMessage: '', codeAttempt: 0 } });
  }

  async load(): Promise<void> {
    const storageKey = validTarget(this.ports.slug) ? siteKey(this.ports.slug) : this.ports.slug === '' ? ACCOUNT_KEY : '';
    try { this.token = storageKey ? JSON.parse(this.ports.localStorage.getItem(storageKey) || 'null')?.token || '' : ''; } catch { this.token = ''; }
    if (!this.token) { this.emit({ failed: true }); return; }
    try {
      const response = await this.ports.fetch('/auth/security', { headers: this.headers() });
      if (response.status === 401) { this.signIn(); return; }
      if (!response.ok) throw Error();
      const data = await response.json() as Record<string, unknown>;
      if (typeof data.email !== 'string' || !Array.isArray(data.passkeys)) throw Error();
      this.confirmedUntil = typeof data.confirmedFor === 'number' && data.confirmedFor > 0 ? this.now() + data.confirmedFor * 1000 : 0;
      this.emit({ loaded: true, failed: false, email: data.email, ...this.methods(data) });
    } catch { this.emit({ failed: true, message: this.text.loadFailed }); }
  }

  private methods(data: Record<string, unknown>): Partial<SecurityState> {
    return {
      passkeys: Array.isArray(data.passkeys) ? data.passkeys as PasskeyRow[] : this.state.passkeys,
      twoStep: data.twoStep === 'on' || data.twoStep === 'pending' ? data.twoStep : 'off',
      recoveryLeft: typeof data.recoveryLeft === 'number' ? data.recoveryLeft : 0,
      password: data.password === true,
      sms: data.sms === true,
      phone: typeof data.phone === 'string' ? data.phone : null
    };
  }

  add() { return this.run({ kind: 'add' }); }
  remove(id: string) { return this.run({ kind: 'remove', id }); }
  startTwoStep() { return this.run({ kind: 'twoStepStart' }); }
  turnOffTwoStep() { return this.run({ kind: 'twoStepOff' }); }
  renewRecovery() { return this.run({ kind: 'recovery' }); }
  removePassword() { return this.run({ kind: 'passwordRemove' }); }
  setPassword(password: string) {
    if (password.length < 12 || password.length > 128) { this.emit({ passwordMessage: this.text.passwordLength }); return Promise.resolve(); }
    return this.run({ kind: 'password', password });
  }
  sendPhoneCode(phone: string) {
    if (!this.state.sms) return Promise.resolve();
    const normalized = normalizePhone(phone);
    if (!normalized) { this.emit({ phoneMessage: this.common.phoneInvalid }); return Promise.resolve(); }
    return this.run({ kind: 'phoneSend', phone: normalized });
  }
  removePhone() { return this.state.phone ? this.run({ kind: 'phoneRemove' }) : Promise.resolve(); }
  cancel() { if (!this.state.busy) this.emit({ confirm: undefined, setup: undefined, phoneSetup: undefined, phoneMessage: '', message: '' }); }
  dismissRecovery() { this.emit({ recoveryCodes: undefined, message: '' }); }

  private async run(pending: Pending): Promise<void> {
    if (this.state.busy || !this.state.loaded) return;
    if (pending.kind === 'add' && !this.ports.supported) { this.emit({ message: this.text.passkeyUnsupported }); return; }
    this.emit({ message: '', passwordMessage: '', phoneMessage: '' });
    if (this.now() >= this.confirmedUntil) { this.ask(pending); return; }
    this.emit({ busy: true, adding: pending.kind === 'add' });
    try { await this.perform(pending); } finally { this.emit({ busy: false, adding: false }); }
  }

  /** Sends one change; a 403 means the window closed, so the confirmation is asked for again. */
  private async send(path: string, method: string, body?: unknown): Promise<Response | 'handled'> {
    let response: Response;
    try {
      response = await this.ports.fetch(path, { method, headers: this.headers({ 'X-Login-Language': this.ports.locale, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }), body: body === undefined ? undefined : JSON.stringify(body) });
    } catch { this.emit({ message: this.text.changeError }); return 'handled'; }
    if (response.status === 401) { this.signIn(); return 'handled'; }
    if (response.status === 429) { this.emit({ message: throttleMessage(this.ports.locale, retryMinutes(response)) }); return 'handled'; }
    return response;
  }

  private async perform(pending: Pending): Promise<void> {
    if (pending.kind === 'add') {
      const outcome = await addPasskey(this.ports.fetch, this.ports.webAuthn, this.token, this.ports.locale);
      if (outcome === 'signIn') { this.signIn(); return; }
      if (outcome === 'confirm') { this.ask(pending); return; }
      if (outcome === 'cancelled') return;
      if (outcome === 'added') { await this.refresh(); this.emit({ message: this.text.passkeyAdded }); return; }
      this.emit({ message: outcome === 'limit' ? this.text.passkeyLimit : outcome === 'rate' ? this.common.rate : this.text.passkeyFailed });
      return;
    }
    if (pending.kind === 'phoneConfirm') {
      const response = await this.send('/auth/security/phone/confirm', 'POST', { code: pending.code });
      if (response === 'handled') return;
      if (response.status === 403) { this.ask(pending); return; }
      if (response.status === 400) {
        const setup = this.state.phoneSetup ?? { fieldMessage: '', codeAttempt: 0 };
        this.emit({ phoneSetup: { ...setup, codeAttempt: setup.codeAttempt + 1, fieldMessage: this.common.smsInvalid } });
        return;
      }
      if (!response.ok) { this.emit({ message: this.text.changeError }); return; }
      await this.refresh();
      this.emit({ phoneSetup: undefined, message: this.text.phoneSaved });
      return;
    }
    const request = pending.kind === 'remove' ? ['/auth/security/passkeys/' + encodeURIComponent(pending.id), 'DELETE'] as const
      : pending.kind === 'twoStepStart' ? ['/auth/security/two-step', 'POST', {}] as const
      : pending.kind === 'twoStepOff' ? ['/auth/security/two-step', 'DELETE'] as const
      : pending.kind === 'recovery' ? ['/auth/security/two-step/recovery-codes', 'POST', {}] as const
      : pending.kind === 'password' ? ['/auth/security/password', 'PUT', { password: pending.password }] as const
      : pending.kind === 'phoneSend' ? ['/auth/security/phone', 'POST', { phone: pending.phone }] as const
      : pending.kind === 'phoneRemove' ? ['/auth/security/phone', 'DELETE'] as const
      : ['/auth/security/password', 'DELETE'] as const;
    const response = await this.send(request[0], request[1], request[2]);
    if (response === 'handled') return;
    if (response.status === 403) { this.ask(pending); return; }
    if (pending.kind === 'password' && (response.status === 400 || response.status === 422)) {
      this.emit({ passwordMessage: response.status === 422 ? this.text.passwordBreached : this.text.passwordLength });
      return;
    }
    if (pending.kind === 'phoneSend' && response.status === 400) {
      this.emit({ phoneMessage: this.common.phoneInvalid });
      return;
    }
    if (!response.ok && !(response.status === 404 && (pending.kind === 'remove' || pending.kind === 'passwordRemove' || pending.kind === 'phoneRemove'))) { this.emit({ message: this.text.changeError }); return; }
    if (pending.kind === 'phoneSend') {
      this.emit({ phoneSetup: { fieldMessage: '', codeAttempt: 0 }, message: this.text.phoneCodeLead });
      return;
    }
    const data = await response.json().catch(() => ({})) as { secret?: unknown; uri?: unknown; recoveryCodes?: unknown };
    if (pending.kind === 'twoStepStart') {
      if (typeof data.secret !== 'string' || typeof data.uri !== 'string') { this.emit({ message: this.text.changeError }); return; }
      this.emit({ setup: { secret: data.secret, uri: data.uri, fieldMessage: '', codeAttempt: 0 } });
      return;
    }
    await this.refresh();
    if (pending.kind === 'recovery' && Array.isArray(data.recoveryCodes)) { this.emit({ recoveryCodes: data.recoveryCodes as string[], message: this.text.recoveryNew }); return; }
    const done: Partial<Record<Pending['kind'], string>> = { remove: this.text.passkeyRemoved, twoStepOff: this.text.twoStepOffDone, password: this.text.passwordSaved, passwordRemove: this.text.passwordRemoved, phoneRemove: this.text.phoneRemoved };
    this.emit({ message: done[pending.kind] ?? '' });
  }

  /** Confirms the 6-digit SMS enrollment code to save the phone number. */
  async confirmPhone(code: string): Promise<'invalid' | 'done' | 'none'> {
    const setup = this.state.phoneSetup;
    if (this.state.busy || !setup) return 'none';
    const normalized = normalizeCode(code), codeAttempt = setup.codeAttempt + 1;
    if (!normalized) { this.emit({ phoneSetup: { ...setup, codeAttempt, fieldMessage: this.common.smsFormat } }); return 'invalid'; }
    this.emit({ busy: true, message: '' });
    try {
      const response = await this.send('/auth/security/phone/confirm', 'POST', { code: normalized });
      if (response === 'handled') return 'none';
      if (response.status === 403) { this.ask({ kind: 'phoneConfirm', code: normalized }); return 'none'; }
      if (response.status === 400) { this.emit({ phoneSetup: { ...setup, codeAttempt, fieldMessage: this.common.smsInvalid } }); return 'invalid'; }
      if (!response.ok) { this.emit({ message: this.text.changeError }); return 'none'; }
      await this.refresh();
      this.emit({ phoneSetup: undefined, message: this.text.phoneSaved });
      return 'done';
    } finally { this.emit({ busy: false }); }
  }

  /** The first code from the app turns two-step verification on; the recovery codes then show once. */
  async finishSetup(code: string): Promise<'invalid' | 'done' | 'none'> {
    const setup = this.state.setup;
    if (this.state.busy || !setup) return 'none';
    const normalized = normalizeCode(code), codeAttempt = setup.codeAttempt + 1;
    if (!normalized) { this.emit({ setup: { ...setup, codeAttempt, fieldMessage: this.common.format } }); return 'invalid'; }
    this.emit({ busy: true, message: '' });
    try {
      const response = await this.send('/auth/security/two-step/confirm', 'POST', { code: normalized });
      if (response === 'handled') return 'none';
      if (response.status === 403) { this.emit({ setup: undefined }); this.ask({ kind: 'twoStepStart' }); return 'none'; }
      if (response.status === 400) { this.emit({ setup: { ...setup, codeAttempt, fieldMessage: this.common.secondInvalid } }); return 'invalid'; }
      const data = await response.json().catch(() => null) as { recoveryCodes?: unknown } | null;
      if (!response.ok || !Array.isArray(data?.recoveryCodes)) { this.emit({ message: this.text.changeError }); return 'none'; }
      await this.refresh();
      this.emit({ setup: undefined, recoveryCodes: data.recoveryCodes as string[], message: this.text.twoStepOn });
      return 'done';
    } finally { this.emit({ busy: false }); }
  }

  private async refresh() {
    try {
      const response = await this.ports.fetch('/auth/security', { headers: this.headers() });
      if (response.ok) this.emit(this.methods(await response.json() as Record<string, unknown>));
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
    const app = this.state.twoStep === 'on', codeAttempt = confirm.codeAttempt + 1;
    // An app code is six digits; with two-step on, a recovery code also confirms, so it passes as typed.
    const value = normalizeCode(code) ?? (app && code.trim() ? code.trim() : undefined);
    if (!value) { this.emit({ confirm: { ...confirm, codeAttempt, fieldMessage: this.common.format } }); return 'invalid'; }
    this.emit({ busy: true, message: '' });
    let response: Response;
    try {
      response = await this.ports.fetch('/auth/security/confirm', { method: 'POST', body: JSON.stringify({ code: value }), headers: this.headers({ 'Content-Type': 'application/json' }) });
    } catch { this.emit({ busy: false, message: this.common.checkError }); return 'none'; }
    if (response.status === 401) { this.emit({ busy: false }); this.signIn(); return 'none'; }
    if (response.status === 429) { this.emit({ busy: false, message: throttleMessage(this.ports.locale, retryMinutes(response)) }); return 'none'; }
    if (response.status === 400) { this.emit({ busy: false, confirm: { ...confirm, codeAttempt, fieldMessage: app ? this.common.secondInvalid : this.common.invalid } }); return 'invalid'; }
    if (!response.ok) { this.emit({ busy: false, message: this.common.checkError }); return 'none'; }
    const data = await response.json().catch(() => null) as { confirmedFor?: unknown } | null;
    this.confirmedUntil = this.now() + (typeof data?.confirmedFor === 'number' ? data.confirmedFor : 600) * 1000;
    this.emit({ confirm: undefined, message: this.text.confirmed, adding: confirm.pending.kind === 'add' });
    try { await this.perform(confirm.pending); } finally { this.emit({ busy: false, adding: false }); }
    return 'confirmed';
  }
}
