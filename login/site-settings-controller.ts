import { siteSettingsCopy, throttleMessage, type Locale } from './copy.ts';
import { retryMinutes, siteKey, validTarget } from './controller.ts';
import type { FetchLike, Store } from './step.ts';

export interface SiteSettingsState {
  busy: boolean;
  restored: boolean;
  restoreFailed: boolean;
  siteLabel: string;
  canManagePeople: boolean;
  message: string;
}

export interface SiteSettingsPorts {
  slug: string;
  locale: Locale;
  fetch: FetchLike;
  localStorage: Store;
  replace: (url: string) => void;
}

export const createSiteSettingsController = (ports: SiteSettingsPorts, update: (state: SiteSettingsState) => void) =>
  new SiteSettingsController(ports, update);

/** Restores and validates the Member's bound Site session for `/<slug>/settings` across every role. */
class SiteSettingsController {
  state: SiteSettingsState = {
    busy: true, restored: false, restoreFailed: false, siteLabel: '', canManagePeople: false, message: ''
  };
  private token = '';
  private text: typeof siteSettingsCopy[Locale];

  constructor(private ports: SiteSettingsPorts, private update: (state: SiteSettingsState) => void) {
    this.text = siteSettingsCopy[ports.locale];
  }

  private emit(patch: Partial<SiteSettingsState>) { this.state = { ...this.state, ...patch }; this.update(this.state); }
  private signIn() { this.ports.replace(validTarget(this.ports.slug) ? '/?site=' + encodeURIComponent(this.ports.slug) + '&to=settings&lang=' + this.ports.locale : '/'); }

  private checkRestore(response: Response): boolean {
    if (response.status === 401 || response.status === 403) { this.signIn(); return false; }
    if (response.status === 429) {
      this.emit({ restoreFailed: true, message: this.text.loadFailed + ' ' + throttleMessage(this.ports.locale, retryMinutes(response)) });
      return false;
    }
    if (!response.ok) throw Error();
    return true;
  }

  async restore(): Promise<void> {
    this.emit({ busy: true, restored: false, restoreFailed: false, message: '' });
    try {
      if (!validTarget(this.ports.slug)) { this.signIn(); return; }
      try { this.token = JSON.parse(this.ports.localStorage.getItem(siteKey(this.ports.slug)) || 'null')?.token || ''; } catch { this.token = ''; }
      if (!this.token) { this.signIn(); return; }
      const headers = { Authorization: 'Bearer ' + this.token };
      const [sessionRes, accessRes, sitesRes] = await Promise.all([
        this.ports.fetch('/auth/api/get-session', { headers }),
        this.ports.fetch('/' + encodeURIComponent(this.ports.slug) + '/settings', { headers }),
        this.ports.fetch('/auth/sites', { headers })
      ]);
      if (!this.checkRestore(sessionRes)) return;
      const data = await sessionRes.json() as { session?: unknown } | null;
      if (!data?.session) { this.signIn(); return; }
      if (!this.checkRestore(accessRes) || !this.checkRestore(sitesRes)) return;
      const list = await sitesRes.json();
      if (!Array.isArray(list)) throw Error();
      const site = list.find((item: { slug?: unknown }) => item?.slug === this.ports.slug) as { slug?: unknown; label?: unknown; role?: unknown } | undefined;
      if (!site) { this.signIn(); return; }
      this.emit({
        siteLabel: typeof site.label === 'string' && site.label ? site.label : this.ports.slug,
        canManagePeople: site.role === 'owner' || site.role === 'it',
        restored: true
      });
    } catch { this.emit({ restoreFailed: true, message: this.text.loadFailed }); }
    finally { this.emit({ busy: false }); }
  }
}
