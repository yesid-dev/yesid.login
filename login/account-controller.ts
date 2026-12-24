import { CODE_TTL_MS } from '../src/shared.ts';
import { accountCopy, copy, throttleMessage, type Locale } from './copy.ts';
import { managesPeople, MemberSession, retryMinutes, scopeOf, type SessionPorts, type SessionSite } from './session.ts';
import { clearAccount, normalizeCode, readAccount, saveAccount, scheduleExpiry, type AccountStage, type Store } from './step.ts';

export type AccountStepName = 'ask' | 'current' | 'enter' | 'done';
export interface AccountState {
  step: AccountStepName; email: string; currentEmail: string; busy: boolean; restored: boolean; restoreFailed: boolean; canManagePeople: boolean;
  sites: SessionSite[];
  message: string; fieldMessage: string; codeAttempt: number; storageWarning: boolean; expired: boolean; resending: boolean; lostChange: boolean;
}
export interface AccountPorts extends SessionPorts {
  slug: string; theme: () => 'light' | 'dark'; sessionStorage: Store; now?: () => number; onExpire?: () => void;
}

export const createAccountController = (ports: AccountPorts, update: (state: AccountState) => void) => new AccountController(ports, update);

class AccountController {
  state: AccountState = {
    step: 'ask', email: '', currentEmail: '', busy: true, restored: false, restoreFailed: false, canManagePeople: false, sites: [],
    message: '', fieldMessage: '', codeAttempt: 0, storageWarning: false, expired: false, resending: false, lostChange: false
  };
  private session: MemberSession; private userId = ''; private expiresAt = 0; private stopExpiry = () => {};
  private now: () => number; private common: typeof copy[Locale]; private text: typeof accountCopy[Locale];

  constructor(private ports: AccountPorts, private update: (state: AccountState) => void) {
    this.now = ports.now ?? (() => Date.now());
    this.common = copy[ports.locale]; this.text = accountCopy[ports.locale];
    this.session = new MemberSession(ports, scopeOf(ports.slug), 'account');
  }

  private emit(patch: Partial<AccountState>) { this.state = { ...this.state, ...patch }; this.update(this.state); }
  private clearTimer() { this.stopExpiry(); this.stopExpiry = () => {}; }
  private armExpiry(expiresAt: number) { this.expiresAt = expiresAt; this.clearTimer(); this.stopExpiry = scheduleExpiry(expiresAt, () => this.expire(), this.now); }
  /** Where this page keeps its unfinished email change: apart for each Site, and for Account. */
  private recoveryKey() { return this.ports.slug || 'account'; }
  private signIn() { this.clearTimer(); clearAccount(this.ports.sessionStorage, this.recoveryKey()); this.session.signIn(); }
  private retain(stage: AccountStage, email = this.state.email, sentAt = this.now()) {
    if (!saveAccount(this.ports.sessionStorage, this.recoveryKey(), this.userId, stage, email, sentAt)) this.emit({ storageWarning: true });
  }

  /** A-5: whichever address now holds, sign in afresh rather than reopen the Editor with the old token. */
  signInAgain() { this.session.forget(); this.signIn(); }
  async signOut(): Promise<void> {
    if (this.state.busy || !this.session.active) return;
    this.emit({ busy: true, message: '' });
    try {
      const response = await this.session.request('/auth/api/sign-out', { method: 'POST', body: {} });
      if (!response.ok && response.status !== 401) throw Error();
      this.session.forget(); this.clearTimer(); clearAccount(this.ports.sessionStorage, this.recoveryKey());
      this.ports.replace('/?lang=' + this.ports.locale);
    } catch { this.emit({ message: this.common.checkError }); }
    finally { this.emit({ busy: false }); }
  }
  setEmail(email: string) { this.emit({ email }); if (this.state.restored) this.retain('address', email); }
  dispose() { this.clearTimer(); }

  /** A-7: the stage stays, the digits stay, the check is disabled and Request another code leads on. */
  private expire() {
    if ((this.state.step !== 'current' && this.state.step !== 'enter') || this.state.expired || this.state.lostChange) return;
    this.clearTimer();
    const message = this.state.message === this.text.sentCurrent || this.state.message === this.text.sent ? '' : this.state.message;
    this.emit({ expired: true, message }); this.ports.onExpire?.();
  }

  async restore(): Promise<void> {
    this.emit({ busy: true, restored: false, restoreFailed: false, message: '' });
    try {
      const session = await this.session.restore();
      if (session.kind === 'left') { this.clearTimer(); clearAccount(this.ports.sessionStorage, this.recoveryKey()); return; }
      if (session.kind !== 'ready') {
        this.emit({ restoreFailed: true, message: this.text.loadFailed + (session.kind === 'rate' ? ' ' + throttleMessage(this.ports.locale, session.minutes) : '') });
        return;
      }
      this.userId = session.id;
      const canManagePeople = managesPeople(session.sites.find(site => site.slug === this.ports.slug));
      const record = readAccount(this.ports.sessionStorage, this.recoveryKey(), this.userId, this.now());
      let email = this.state.email, step: AccountStepName = 'ask', message = '';
      if (record) {
        email = record.newEmail;
        step = record.stage === 'address' || this.now() >= record.expiresAt ? 'ask' : record.stage === 'current' ? 'current' : 'enter';
        if (record.stage !== 'address' && step === 'ask') message = this.common.expired;
        if (step !== 'ask') this.armExpiry(record.expiresAt);
      }
      this.emit({ currentEmail: session.email, email, step, message, canManagePeople, sites: session.sites, restored: true });
    }
    finally { this.emit({ busy: false }); }
  }

  private async post(operation: string, body: object): Promise<'ok' | 'invalid' | 'lost' | 'handled'> {
    let response: Response;
    try { response = await this.session.request('/auth/api/email-otp/' + operation, { method: 'POST', body }); }
    catch { return 'lost'; }
    if (response.status === 401) { this.signIn(); return 'handled'; }
    if (response.status === 429) { this.emit({ message: throttleMessage(this.ports.locale, retryMinutes(response)) }); return 'handled'; }
    if (response.status === 400) return 'invalid';
    if (!response.ok) throw Error();
    const data = await response.json() as { success?: unknown; status?: unknown } | null;
    if (data?.success !== true && data?.status !== true) throw Error();
    return 'ok';
  }

  async submit(code: string): Promise<'none' | 'code-error' | 'clear-code' | 'done' | 'lost'> {
    if (this.state.busy || !this.state.restored || this.state.expired) return 'none';
    if (this.state.step !== 'ask' && this.expiresAt && this.now() >= this.expiresAt) { this.expire(); return 'none'; }
    this.emit({ fieldMessage: '', message: '' });
    const normalized = this.state.step === 'ask' ? undefined : normalizeCode(code);
    if (this.state.step !== 'ask' && normalized === undefined) {
      this.emit({ fieldMessage: this.common.format, message: '', codeAttempt: this.state.codeAttempt + 1 });
      return 'code-error';
    }
    this.emit({ busy: true });
    const sentAt = this.now(), step = this.state.step, trimmed = this.state.email.trim();
    try {
      const outcome = await this.post(
        step === 'ask' ? 'send-verification-otp' : step === 'current' ? 'request-email-change' : 'change-email',
        step === 'ask' ? { type: 'email-verification' } : { newEmail: trimmed, otp: normalized }
      );
      if (outcome === 'handled') return 'none';
      if (outcome === 'invalid' && step !== 'ask') { this.emit({ busy: false, fieldMessage: this.common.invalid, message: '', codeAttempt: this.state.codeAttempt + 1 }); return 'code-error'; }
      // A-5: a lost reply to the change may hide a completed change, so both sign-ins are offered.
      if (outcome === 'lost' && step === 'enter') { this.clearTimer(); this.emit({ lostChange: true, message: this.text.lost }); return 'lost'; }
      if (outcome !== 'ok') throw Error();
      if (step === 'ask' || step === 'current') {
        const nextStep: AccountStepName = step === 'ask' ? 'current' : 'enter';
        this.armExpiry(sentAt + CODE_TTL_MS);
        this.emit({ email: trimmed, step: nextStep, expired: false, message: nextStep === 'current' ? this.text.sentCurrent : this.text.sent });
        this.retain(nextStep === 'current' ? 'current' : 'new', trimmed, sentAt);
        return 'clear-code';
      }
      this.clearTimer(); clearAccount(this.ports.sessionStorage, this.recoveryKey());
      this.session.forget();
      this.emit({ step: 'done', message: this.text.done });
      return 'done';
    } catch {
      this.emit({ message: step === 'ask' ? this.text.sendFailed : step === 'current' ? this.text.checkFailed : this.text.changeFailed });
      return 'none';
    } finally { this.emit({ busy: false }); }
  }

  /** A-6 in A2: repeat A1's request for the same new address. In A3 a new current-address proof comes first. */
  async requestAnother(): Promise<'sent' | 'failed' | 'restarted' | 'none'> {
    if (this.state.busy || !this.state.restored) return 'none';
    if (this.state.step === 'enter') { this.startAgain(); return 'restarted'; }
    this.emit({ fieldMessage: '', message: '', busy: true, resending: true });
    const sentAt = this.now();
    try {
      const outcome = await this.post('send-verification-otp', { type: 'email-verification' });
      if (outcome === 'handled') return 'failed';
      if (outcome !== 'ok') throw Error();
      this.armExpiry(sentAt + CODE_TTL_MS);
      this.emit({ expired: false, message: this.text.sentCurrent });
      this.retain('current', this.state.email, sentAt);
      return 'sent';
    } catch { this.emit({ message: this.text.sendFailed }); return 'failed'; }
    finally { this.emit({ busy: false, resending: false }); }
  }

  /** A-6: Back and Start again return to A1 with the new address kept. From A3 a note explains the next current-address code. */
  startAgain(): boolean {
    if (this.state.busy || !this.state.restored) return false;
    const fromNew = this.state.step === 'enter';
    this.clearTimer(); this.expiresAt = 0;
    this.emit({ step: 'ask', fieldMessage: '', expired: false, message: fromNew ? this.text.again : '' });
    this.retain('address');
    return true;
  }
}
