import { siteSettingsCopy, throttleMessage, type Locale } from './copy.ts';
import { managesPeople, MemberSession, scopeOf, type SessionPorts } from './session.ts';

export interface SiteSettingsState {
  busy: boolean;
  restored: boolean;
  restoreFailed: boolean;
  siteLabel: string;
  canManagePeople: boolean;
  message: string;
}

export interface SiteSettingsPorts extends SessionPorts { slug: string }

export const createSiteSettingsController = (ports: SiteSettingsPorts, update: (state: SiteSettingsState) => void) =>
  new SiteSettingsController(ports, update);

/** Restores and validates the Member's bound Site session for `/<slug>/settings` across every role. */
class SiteSettingsController {
  state: SiteSettingsState = {
    busy: true, restored: false, restoreFailed: false, siteLabel: '', canManagePeople: false, message: ''
  };
  private session: MemberSession;
  private text: typeof siteSettingsCopy[Locale];

  constructor(private ports: SiteSettingsPorts, private update: (state: SiteSettingsState) => void) {
    this.text = siteSettingsCopy[ports.locale];
    this.session = new MemberSession(ports, ports.slug ? scopeOf(ports.slug) : undefined, 'settings');
  }

  private emit(patch: Partial<SiteSettingsState>) { this.state = { ...this.state, ...patch }; this.update(this.state); }

  async restore(): Promise<void> {
    this.emit({ busy: true, restored: false, restoreFailed: false, message: '' });
    try {
      const session = await this.session.restore();
      if (session.kind === 'left') return;
      if (session.kind !== 'ready') {
        this.emit({ restoreFailed: true, message: this.text.loadFailed + (session.kind === 'rate' ? ' ' + throttleMessage(this.ports.locale, session.minutes) : '') });
        return;
      }
      const site = session.sites.find(item => item.slug === this.ports.slug);
      this.emit({ siteLabel: site?.label ?? this.ports.slug, canManagePeople: managesPeople(site), restored: true });
    } finally { this.emit({ busy: false }); }
  }
}
