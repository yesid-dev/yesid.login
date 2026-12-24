import { normalizePhone } from '../src/phone.ts';
import { CODE_TTL_MS, parseLocale, validSlug } from '../src/shared.ts';
import type { Locale, Message } from './copy.ts';
import type { PasskeyOutcome } from './passkey.ts';
import { forgetToken, RETURN_PAGES, retryMinutes, savedToken, saveToken, type ReturnTo, type Scope } from './session.ts';
import { clearStep, normalizeCode, readStep, saveStep, scheduleExpiry, type FetchLike, type Store } from './step.ts';
import { TURNSTILE_ACTIONS, TURNSTILE_HEADER, type TurnstileAction, type TurnstilePort } from './turnstile.ts';

export const USER_KEY = 'sveltia-cms.user';
export const validTarget = validSlug;

type Site = { slug: string; label: string; role?: string };
export type SiteDestination = 'editor' | ReturnTo;
export type Handover = { retry: () => void; dispose: () => void };
export type State = {
  step: 'ask' | 'enter' | 'second' | 'sites' | 'loadingSites' | 'sitesFailure' | 'opening';
  channel: 'email' | 'sms';
  busy: boolean; email: string; phone: string; expired: boolean; expiresAt: number; storageWarning: boolean; codeAttempt: number;
  empty?: boolean; switching?: boolean; resumed?: boolean; opening?: string; openError?: string;
  operation?: 'send' | 'verify' | 'passkey' | 'password' | 'second'; retryMinutes?: number; sentAt?: number; message?: Message; sites: Site[];
};
export interface Ports {
  fetch: FetchLike; storage: Store; sessionStorage?: Store; search: string;
  navigate: (path: string) => void; handOver: (token: string, update: (message: Message) => void) => Handover;
  now?: () => number; onExpire?: () => void; turnstile?: TurnstilePort;
}

export const createController = (ports: Ports, popup: boolean, update: (state: State) => void) => new LoginController(ports, popup, update);

class LoginController {
  state: State;
  token = '';
  handoff?: Handover;
  requested: string;
  accountTarget: boolean;
  left = false;
  private afterBind?: ReturnTo;
  private failedOpen?: { slug: string; destination: SiteDestination; locale?: Locale };
  private stopExpiry = () => {};
  private warnedStorage = false;
  private now: () => number;

  constructor(private ports: Ports, private popup: boolean, private update: (state: State) => void) {
    this.now = ports.now ?? (() => Date.now());
    const params = new URLSearchParams(ports.search);
    this.requested = params.get('site') || '';
    this.accountTarget = !popup && !validTarget(this.requested) && params.has('account');
    const to = params.get('to');
    if (!popup && !params.has('switch') && validTarget(this.requested)) this.afterBind = RETURN_PAGES.find(page => page === to);
    const pending = ports.sessionStorage ? readStep(ports.sessionStorage, this.now()) : undefined;
    const expired = !!pending && this.now() >= pending.expiresAt;
    this.state = pending
      ? { step: 'enter', channel: 'email', busy: false, email: pending.email, phone: '', expired, expiresAt: pending.expiresAt, sentAt: pending.sentAt, storageWarning: false, codeAttempt: 0, message: 'neutral', sites: [] }
      : { step: 'ask', channel: 'email', busy: false, email: '', phone: '', expired: false, expiresAt: 0, storageWarning: false, codeAttempt: 0, sites: [] };
    if (pending && !expired) this.armExpiry(pending.expiresAt);
  }

  private emit(patch: Partial<State>) { this.state = { ...this.state, ...patch }; this.update(this.state); }
  private clearPending() { this.stopExpiry(); this.stopExpiry = () => {}; if (this.ports.sessionStorage) clearStep(this.ports.sessionStorage); }
  private armExpiry(expiresAt: number) { this.stopExpiry(); this.stopExpiry = scheduleExpiry(expiresAt, () => this.expire(), this.now); }
  private expire() {
    if (this.state.step !== 'enter' || this.state.expired) return;
    this.stopExpiry(); this.stopExpiry = () => {};
    this.emit({ expired: true }); this.ports.onExpire?.();
  }
  /** The session this page was asked to resume, if any. */
  private get target(): Scope | undefined { return validTarget(this.requested) ? { site: this.requested } : this.accountTarget ? 'account' : undefined; }
  private get saved(): string { return !this.popup && this.target ? savedToken(this.ports.storage, this.target) : ''; }
  get resumable(): boolean { return this.saved !== ''; }

  private async navigate(slug: string, destination?: SiteDestination, locale?: Locale) {
    if (!validTarget(slug)) return;
    const response = await this.ports.fetch('/auth/bind', {
      method: 'POST', headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ slug })
    });
    if (response.status === 401) { this.sessionEnded(); return; }
    if (!response.ok) throw Error('openFailure');
    if (this.popup) {
      this.emit({ step: 'opening', message: 'openingEditor' });
      this.handoff ??= this.ports.handOver(this.token, message => {
        if (message === 'connected' || message === 'reopen') this.clearPending();
        this.emit({ message });
      });
      return;
    }
    try { saveToken(this.ports.storage, { site: slug }, this.token); } catch { throw Error('editorStorage'); }
    this.clearPending();
    this.left = true;
    const target = destination ?? (this.afterBind && slug === this.requested ? this.afterBind : 'editor');
    const lang = locale ?? parseLocale(new URLSearchParams(this.ports.search).get('lang'));
    if (target === 'settings' || target === 'people') {
      this.ports.navigate('/' + slug + '/' + target + (lang ? '?lang=' + lang : ''));
      return;
    }
    if (target === 'account') {
      this.ports.navigate('/account?site=' + encodeURIComponent(slug) + (lang ? '&lang=' + lang : ''));
      return;
    }
    this.ports.navigate('/' + slug + '/');
  }

  async open(slug: string, destination?: SiteDestination, locale?: Locale) {
    if (this.state.busy || !this.state.sites.some(site => site.slug === slug)) return;
    const target = destination ?? (this.failedOpen?.slug === slug ? this.failedOpen.destination : undefined);
    const nextLocale = locale ?? (this.failedOpen?.slug === slug ? this.failedOpen.locale : undefined);
    await this.openRow(slug, target, nextLocale);
  }
  async openAccount(locale?: Locale) {
    if (this.popup || this.state.busy || !this.token || !this.state.sites.length) return;
    this.emit({ busy: true, opening: '@account', openError: undefined, message: undefined });
    try { await this.navigateAccount(locale); }
    catch (error) {
      this.emit({ step: 'sites', opening: undefined, message: error instanceof Error && error.message === 'editorStorage' ? 'editorStorage' : 'openFailure' });
    } finally { this.emit({ busy: false }); }
  }
  private async navigateAccount(locale?: Locale) {
    // Check storage writability before binding so blocked storage never traps the session on @account.
    try { saveToken(this.ports.storage, 'account', this.token); } catch { throw Error('editorStorage'); }
    let response: Response;
    try {
      response = await this.ports.fetch('/auth/bind', {
        method: 'POST', headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'account' })
      });
    } catch {
      forgetToken(this.ports.storage, 'account');
      throw Error('openFailure');
    }
    if (response.status === 401) {
      forgetToken(this.ports.storage, 'account');
      this.sessionEnded();
      return;
    }
    if (!response.ok) {
      forgetToken(this.ports.storage, 'account');
      throw Error('openFailure');
    }
    const lang = locale ?? parseLocale(new URLSearchParams(this.ports.search).get('lang'));
    this.clearPending();
    this.left = true;
    this.ports.navigate('/account' + (lang ? '?lang=' + lang : ''));
  }
  private async openRow(slug: string, destination?: SiteDestination, locale?: Locale) {
    this.emit({ busy: true, opening: slug, openError: undefined, message: undefined });
    try {
      await this.navigate(slug, destination, locale);
      this.failedOpen = undefined;
    } catch (error) {
      this.failedOpen = destination ? { slug, destination, locale } : undefined;
      this.emit({ step: 'sites', opening: undefined, openError: slug, message: error instanceof Error && error.message === 'editorStorage' ? 'editorStorage' : undefined });
    } finally { this.emit({ busy: false }); }
  }

  private sessionEnded() {
    if (this.target) forgetToken(this.ports.storage, this.target);
    this.token = ''; this.failedOpen = undefined; this.dispose();
    this.emit({ step: 'ask', channel: 'email', sites: [], switching: false, resumed: false, message: 'sessionEnded', opening: undefined, openError: undefined });
  }

  back() {
    if (this.state.busy) return;
    // Leaving the second step drops its unfinished session; it lapses on the server within ten minutes.
    if (this.state.step === 'second') this.token = '';
    this.clearPending(); this.emit({ step: 'ask', expired: false, expiresAt: 0, message: undefined });
  }
  retrySites() { return this.attempt(() => this.choose(this.token, this.state.resumed), 'sitesError'); }
  retryHandover() { this.handoff?.retry(); }
  dispose() { this.stopExpiry(); this.stopExpiry = () => {}; this.handoff?.dispose(); this.handoff = undefined; }

  switchSite() {
    return this.attempt(async () => {
      const response = await this.ports.fetch('/auth/api/sign-out', {
        method: 'POST', headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' }, body: '{}'
      });
      if (!response.ok) throw Error('checkError');
      if (this.target) forgetToken(this.ports.storage, this.target);
      this.token = ''; this.requested = ''; this.accountTarget = false; this.left = false; this.failedOpen = undefined; this.clearPending(); this.dispose();
      this.emit({ step: 'ask', sites: [], switching: false, resumed: false, message: undefined });
      const query = new URLSearchParams(this.ports.search); query.delete('site'); query.delete('switch'); query.delete('to'); query.delete('account');
      this.ports.navigate('/' + (query.size ? '?' + query.toString() : ''));
    }, 'checkError');
  }

  private post(path: string, body: object, locale?: Locale, theme?: string, turnstileToken?: string) {
    return this.ports.fetch('/auth/api' + path, {
      method: 'POST', body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        ...(locale ? { 'X-Login-Language': locale } : {}),
        ...(theme ? { 'X-Login-Theme': theme } : {}),
        ...(turnstileToken ? { [TURNSTILE_HEADER]: turnstileToken } : {})
      }
    });
  }

  /** Shows the wait for a throttled reply. */
  private throttled(response: Response): boolean {
    if (response.status === 429) this.emit({ message: 'rate', retryMinutes: retryMinutes(response) });
    return response.status === 429;
  }

  /** One request that Turnstile may guard, with a fresh single-use token. Undefined when the outcome is already on screen. */
  private async guarded(action: TurnstileAction, request: (token?: string) => Promise<Response>): Promise<Response | undefined> {
    const { turnstile } = this.ports, check = turnstile ? await turnstile.token(action) : undefined;
    if (check && !check.ok) { this.emit({ message: check.reason === 'load' ? 'turnstileLoad' : 'turnstileFailed' }); return undefined; }
    let response: Response;
    try { response = await request(check?.token); } finally { turnstile?.reset(); }
    if (response.status === 403 && turnstile) { this.emit({ message: 'turnstileFailed' }); return undefined; }
    return this.throttled(response) ? undefined : response;
  }

  async choose(value: string, resumed = false) {
    this.token = value; this.left = false; this.failedOpen = undefined; this.clearPending();
    this.emit({ step: 'loadingSites', sites: [], message: undefined, switching: false, resumed, empty: false, openError: undefined, storageWarning: false });
    let sites: Site[];
    try {
      const response = await this.ports.fetch('/auth/sites', { headers: { Authorization: 'Bearer ' + value } });
      if (response.status === 401) { this.sessionEnded(); return; }
      if (!response.ok) throw Error();
      sites = await response.json();
      if (!Array.isArray(sites) || sites.some(site => !site || typeof site.slug !== 'string' || !validTarget(site.slug) || typeof site.label !== 'string')) throw Error();
    } catch { this.emit({ step: 'sitesFailure', message: 'sitesError' }); return; }
    this.emit({ sites, empty: sites.length === 0 });
    if (this.accountTarget && sites.length > 0) {
      try { await this.navigateAccount(); }
      catch (error) { this.emit({ step: 'sites', message: error instanceof Error && error.message === 'editorStorage' ? 'editorStorage' : 'openFailure' }); }
      return;
    }
    if (validTarget(this.requested) && sites.some(site => site.slug === this.requested)) {
      if (new URLSearchParams(this.ports.search).has('switch')) { this.emit({ step: 'sites', message: 'switchNotice', switching: true }); return; }
      await this.openRow(this.requested); return;
    }
    if (sites.length === 1) { await this.openRow(sites[0].slug); return; }
    this.emit({ step: 'sites', message: sites.length ? undefined : 'empty' });
  }

  private async attempt(work: () => Promise<void>, fallback: Message) {
    if (this.state.busy) return;
    this.emit({ busy: true });
    try { await work(); }
    catch (error) {
      const known: Message[] = ['sitesError', 'sendError', 'invalid', 'smsInvalid', 'checkError', 'passwordInvalid', 'secondInvalid'];
      this.emit({ message: error instanceof Error && known.includes(error.message as Message) ? error.message as Message : fallback });
    } finally { this.emit({ busy: false }); }
  }

  restore() {
    return this.attempt(async () => {
      if (this.popup) return;
      try { this.ports.storage.removeItem(USER_KEY); } catch { /* Optional for sign-in. */ }
      if (this.resumable) await this.choose(this.saved, true);
    }, 'checkError');
  }

  /** Asks for a code by one channel, then waits on the code step until it expires. */
  private async sendCode(channel: State['channel'], address: string, action: TurnstileAction, resending: boolean, request: (token?: string) => Promise<Response>): Promise<boolean> {
    let succeeded = false;
    this.emit({ operation: 'send', message: undefined, retryMinutes: undefined });
    await this.attempt(async () => {
      let sentAt = 0;
      const response = await this.guarded(action, token => { sentAt = this.now(); return request(token); });
      if (!response) return;
      if (channel === 'sms' && response.status === 400) { this.emit({ message: 'phoneInvalid' }); return; }
      if (!response.ok) throw Error('sendError');
      const storageWarning = channel === 'email' && this.keepStep(address, sentAt);
      if (channel === 'sms') this.clearPending();
      const expiresAt = sentAt + CODE_TTL_MS, expired = this.now() >= expiresAt;
      if (!expired) this.armExpiry(expiresAt); else this.stopExpiry();
      succeeded = true;
      this.emit({
        step: 'enter', channel, sentAt, expiresAt, expired, storageWarning,
        ...(channel === 'email' ? { email: address, message: resending ? 'resent' : 'neutral' } : { phone: address, message: resending ? 'smsResent' : 'smsNeutral' })
      });
    }, 'sendError');
    return succeeded;
  }
  /** Remembers the code step for a reload. True once, when this browser blocks storage. */
  private keepStep(email: string, sentAt: number): boolean {
    if (!this.ports.sessionStorage) return this.state.storageWarning;
    if (saveStep(this.ports.sessionStorage, email, sentAt)) return false;
    if (this.warnedStorage) return this.state.storageWarning;
    return this.warnedStorage = true;
  }

  async send(email: string, locale: Locale, theme = 'dark', resending = false): Promise<boolean> {
    if (this.state.busy) return false;
    const address = email.trim();
    return this.sendCode('email', address, TURNSTILE_ACTIONS.emailCode, resending,
      token => this.post('/email-otp/send-verification-otp', { email: address, type: 'sign-in' }, locale, theme, token));
  }

  /** M-1, M-3: sends a 6-digit SMS code to a normalized +1 number, keeping the number in memory only. */
  async sendSms(phone: string, locale: Locale, resending = false): Promise<boolean> {
    if (this.state.busy) return false;
    const number = normalizePhone(phone);
    if (!number) { this.emit({ message: 'phoneInvalid', retryMinutes: undefined }); return false; }
    return this.sendCode('sms', number, TURNSTILE_ACTIONS.smsCode, resending, token => this.ports.fetch('/auth/sms/send', {
      method: 'POST', body: JSON.stringify({ phone: number }),
      headers: { 'Content-Type': 'application/json', 'X-Login-Language': locale, ...(token ? { [TURNSTILE_HEADER]: token } : {}) }
    }));
  }

  /** Checks a typed 6-digit code while it is still valid, then finishes the sign-in. */
  private checkCode(code: string, wording: { format: Message; refused: Message }, request: (code: string) => Promise<Response>): Promise<void> {
    if (this.state.busy) return Promise.resolve();
    if (this.state.expiresAt && this.now() >= this.state.expiresAt) { this.expire(); return Promise.resolve(); }
    if (this.state.expired) return Promise.resolve();
    const normalized = normalizeCode(code), codeAttempt = this.state.codeAttempt + 1;
    if (normalized === undefined) { this.emit({ codeAttempt, message: wording.format }); return Promise.resolve(); }
    this.emit({ codeAttempt, operation: 'verify', message: undefined, retryMinutes: undefined });
    return this.attempt(async () => this.finish(await request(normalized), wording.refused), 'checkError');
  }
  /** Every method ends the same way: a session, a refusal in its own words, or a wait. */
  private async finish(response: Response, refused: Message): Promise<void> {
    if (this.throttled(response)) return;
    if (response.status === 400) throw Error(refused);
    const token = response.ok ? response.headers.get('set-auth-token') : null;
    if (!token) throw Error('checkError');
    await this.signedIn(response, token);
  }

  verify(email: string, code: string) {
    return this.checkCode(code, { format: 'format', refused: 'invalid' }, otp => this.post('/sign-in/email-otp', { email: email.trim(), otp }));
  }
  /** M-2: checks a 6-digit SMS code, then runs the second step or loads the Site list. */
  verifySms(phone: string, code: string) {
    return this.checkCode(code, { format: 'smsFormat', refused: 'smsInvalid' }, value => this.ports.fetch('/auth/sms/sign-in', {
      method: 'POST', body: JSON.stringify({ phone: normalizePhone(phone) ?? this.state.phone, code: value }), headers: { 'Content-Type': 'application/json' }
    }));
  }
  /** T-1: a password the person chose replaces the email code; every refusal reads the same. */
  signInWithPassword(email: string, password: string) {
    if (this.state.busy) return Promise.resolve();
    this.emit({ operation: 'password', message: undefined, retryMinutes: undefined });
    return this.attempt(async () => {
      const response = await this.guarded(TURNSTILE_ACTIONS.password, token => this.post('/sign-in/email', { email: email.trim(), password }, undefined, undefined, token));
      if (response) await this.finish(response, 'passwordInvalid');
    }, 'checkError');
  }

  /**
   * P-1: a passkey replaces both steps and leads to the Site choice. A closed prompt changes nothing on screen. The
   * autofill ceremony waits in the background, so it never marks the page busy.
   */
  async usePasskey(run: () => Promise<PasskeyOutcome>, background = false) {
    if (!background) {
      if (this.state.busy) return;
      this.emit({ busy: true, operation: 'passkey', message: undefined, retryMinutes: undefined });
    }
    let outcome: PasskeyOutcome = 'failed';
    try { outcome = await run(); } finally { if (!background) this.emit({ busy: false }); }
    if (typeof outcome === 'object') { this.clearPending(); await this.choose(outcome.token); return; }
    // In the background only a refusal of a passkey the person picked is theirs to hear; a browser that cannot run the
    // suggestion ceremony must never replace what the page is already saying.
    if (outcome === 'cancelled' || (background && outcome !== 'refused')) return;
    this.emit({ message: outcome === 'rate' ? 'rate' : outcome === 'refused' ? 'passkeyRefused' : 'passkeyError' });
  }

  /** T-2: with two-step verification on, the new session works only after the app code; until then it stays in memory. */
  private async signedIn(response: Response, token: string) {
    this.clearPending();
    if (response.headers.get('X-Login-Second-Factor') === 'required') {
      this.token = token;
      this.emit({ step: 'second', codeAttempt: 0, message: undefined });
      return;
    }
    await this.choose(token);
  }

  /** T-3: an app code or a recovery code completes the sign-in. */
  secondStep(code: string) {
    if (this.state.busy || this.state.step !== 'second') return Promise.resolve();
    const value = code.trim(), codeAttempt = this.state.codeAttempt + 1;
    if (!value) { this.emit({ codeAttempt, message: 'secondInvalid' }); return Promise.resolve(); }
    this.emit({ codeAttempt, operation: 'second', message: undefined, retryMinutes: undefined });
    return this.attempt(async () => {
      const response = await this.ports.fetch('/auth/second-factor', {
        method: 'POST', headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: value })
      });
      if (this.throttled(response)) return;
      if (response.status === 401) { this.sessionEnded(); return; }
      if (response.status === 400) throw Error('secondInvalid');
      if (!response.ok) throw Error('checkError');
      await this.choose(this.token);
    }, 'checkError');
  }
}

export function popupHandover(host: Window, token: string, update: (message: Message) => void): Handover {
  const opener = host.opener, origin = host.location.origin;
  let timer: ReturnType<typeof setTimeout> | undefined, finished = false;
  function dispose() { finished = true; clearTimeout(timer); host.removeEventListener('message', receive); host.removeEventListener('pagehide', leave); }
  function leave(event: PageTransitionEvent) { if (!event.persisted) dispose(); }
  function receive(event: MessageEvent) {
    if (finished || event.origin !== origin || event.source !== opener || event.data !== 'authorizing:github') return;
    dispose(); opener.postMessage('authorization:github:success:' + JSON.stringify({ token }), origin); update('connected');
  }
  function missing() { dispose(); update('reopen'); }
  function retry() {
    if (finished) return;
    clearTimeout(timer);
    if (!opener || opener.closed) { missing(); return; }
    update('openingEditor');
    timer = setTimeout(() => { if (opener.closed) missing(); else update('handoverFailed'); }, 10000);
    try { opener.postMessage('authorizing:github', origin); } catch { missing(); }
  }
  host.addEventListener('message', receive); host.addEventListener('pagehide', leave); retry();
  return { retry, dispose };
}
