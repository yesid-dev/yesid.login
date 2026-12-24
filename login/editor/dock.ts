import { signInAddress } from '../session.ts';
import type { Locale } from '../copy.ts';
import type { Store } from '../step.ts';
import type { EditorWords } from './copy.ts';
import { ENTRY_HASH, updateSettings } from './sveltia.ts';

type Theme = 'dark' | 'light';
const isTheme = (value: unknown): value is Theme => value === 'dark' || value === 'light';
const root = document.documentElement;
const savedTheme = (storage: Store): Theme | undefined => { try { const saved = storage.getItem('theme'); return isTheme(saved) ? saved : undefined; } catch { return undefined; } };
const activeTheme = (storage: Store): Theme => isTheme(root.dataset.theme) ? root.dataset.theme
  : savedTheme(storage) ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
function saveTheme(storage: Store, theme: Theme): void {
  try { storage.setItem('theme', theme); } catch { /* The page keeps the theme it shows. */ }
  updateSettings(storage, settings => ({ ...settings, theme }));
}
/** Hands an explicit Login theme to Sveltia before it reads its settings. */
export function alignTheme(storage: Store): void { const saved = savedTheme(storage); if (saved) saveTheme(storage, saved); }

/** Keeps the tab, the sign-in fallback and the error screen in yesid.dev's name whenever Sveltia redraws them. */
function brand(theme: Theme, siteLabel?: string): void {
  const logo = `/login/favicon-${theme}.svg`, title = siteLabel ? `${siteLabel} | yesid.dev` : 'yesid.dev';
  for (const icon of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')) if (icon.getAttribute('href') !== logo) icon.href = logo;
  const surface = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (surface) surface.content = theme === 'dark' ? '#141414' : '#F3F6FB';
  if (document.title === 'Sveltia CMS' || document.title.endsWith(' – Sveltia CMS')) document.title = document.title.replace(/Sveltia CMS$/, title);
  for (const image of document.querySelectorAll<HTMLImageElement>('img.logo')) {
    const source = image.getAttribute('src') ?? '';
    if (!source.startsWith('data:image/svg+xml') && !source.startsWith('/login/favicon-')) continue;
    if (source !== logo) image.setAttribute('src', logo);
    if (image.nextElementSibling?.tagName === 'H1' && image.getAttribute('data-yesid-entrance-logo') !== 'true') image.setAttribute('data-yesid-entrance-logo', 'true');
  }
  for (const heading of document.querySelectorAll('img.logo ~ h1')) if (heading.textContent?.trim() === 'Sveltia CMS') heading.textContent = title;
}

interface DockOptions { slug: string; lang: Locale; words: EditorWords; siteLabel?: string; managesPeople: boolean; storage: Store }
/** The menu beside Sveltia: theme, Account, Site settings, Switch sites and, for Owners and IT, People. Call `show` once Sveltia is ready. */
export function createDock({ slug, lang, words, siteLabel, managesPeople, storage }: DockOptions): { show(): void } {
  const dock = document.createElement('div'), items = document.createElement('div'), toggle = document.createElement('button');
  let open = false, ready = false;

  function item(tag: 'a' | 'button', className: string, label: string) {
    const element = document.createElement(tag), icon = document.createElement('span'), text = document.createElement('span');
    element.className = className;
    icon.className = 'login-dock-icon'; icon.setAttribute('aria-hidden', 'true');
    text.className = 'login-dock-label'; text.textContent = label;
    element.append(icon, text); items.append(element);
    return { element, text };
  }
  function link(href: string, className: string, label: string, titled = false) {
    const element = item('a', className, label).element as HTMLAnchorElement;
    element.href = href;
    if (titled) element.title = label;
    // Sveltia's body mousedown handler forces target="_blank" on links outside its editor pathname; keep Login <-> CMS in the same tab.
    element.addEventListener('mousedown', event => { event.stopPropagation(); });
  }
  function setOpen(next: boolean) {
    const label = next ? words.closeMenu : words.openMenu;
    open = next;
    dock.setAttribute('data-open', String(next));
    toggle.setAttribute('aria-expanded', String(next)); toggle.setAttribute('aria-label', label); toggle.title = label;
  }
  /** Over an open entry, floating controls would cover the form. */
  function place() {
    const editing = ENTRY_HASH.test(location.hash);
    if (editing && open) setOpen(false);
    dock.hidden = !ready || editing;
  }

  dock.className = 'login-dock'; dock.hidden = true;
  items.className = 'login-dock-items'; items.id = 'login-dock-items';
  const theme = item('button', 'login-theme', ''), themeButton = theme.element as HTMLButtonElement;
  function refresh() {
    const active = activeTheme(storage), next: Theme = active === 'dark' ? 'light' : 'dark', label = next === 'light' ? words.lightTheme : words.darkTheme;
    brand(active, siteLabel);
    theme.text.textContent = label; themeButton.title = label;
    themeButton.setAttribute('aria-label', label); themeButton.setAttribute('data-next-theme', next);
  }
  themeButton.type = 'button';
  themeButton.onclick = () => {
    const next: Theme = activeTheme(storage) === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next; root.dataset.autoTheming = 'false';
    saveTheme(storage, next); refresh();
  };
  link(`/account?site=${encodeURIComponent(slug)}&lang=${lang}`, 'login-account', words.account);
  link(`/${encodeURIComponent(slug)}/settings?lang=${lang}`, 'login-settings', words.siteSettings, true);
  link(signInAddress({ site: slug }) + `&switch=1&lang=${lang}`, 'login-switch', words.switchSite);
  if (managesPeople) link(`/${encodeURIComponent(slug)}/people?lang=${lang}`, 'login-people', words.people, true);

  toggle.type = 'button'; toggle.className = 'login-fab-toggle';
  toggle.setAttribute('aria-controls', 'login-dock-items');
  toggle.onclick = () => setOpen(!open);
  setOpen(false); refresh();
  dock.append(items, toggle);
  document.body.append(dock);

  document.addEventListener('click', event => { if (open && !dock.contains(event.target as Node)) setOpen(false); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && open) { setOpen(false); toggle.focus(); } });
  window.addEventListener('hashchange', place);
  // Sveltia's own theme choice becomes Login's.
  new MutationObserver(() => {
    const active = root.dataset.theme;
    if (!isTheme(active)) return;
    if (root.dataset.autoTheming === 'false' && savedTheme(storage) !== active) { try { storage.setItem('theme', active); } catch { /* The page keeps the theme it shows. */ } }
    refresh();
  }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  // Sveltia adds its own icon and title after it mounts, and redraws its entrance and error screens at will.
  const rebrand = () => brand(activeTheme(storage), siteLabel);
  new MutationObserver(rebrand).observe(document.head, { childList: true, subtree: true, characterData: true });
  let scheduled = false;
  new MutationObserver(records => {
    if (scheduled || !records.some(record => [...record.addedNodes].some(node => node.nodeType === 1))) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; rebrand(); });
  }).observe(document.body, { childList: true, subtree: true });

  return { show() { ready = true; place(); } };
}
