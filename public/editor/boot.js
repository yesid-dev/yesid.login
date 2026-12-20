{
  const SVELTIA_VERSION = '0.261.0';
  const ENTRY_HASH = /^#\/collections\/[^/]+\/(?:entries|new)(?:\/|$)/;
  let storedLanguage = 'fr';
  try { storedLanguage = localStorage.getItem('login.language') || 'fr'; } catch { /* Default language. */ }
  const lang = ['fr', 'en', 'es'].includes(storedLanguage) ? storedLanguage : 'fr';
  const translations = {
    fr: { loading: 'Ouverture de votre éditeur…', failed: 'Impossible d’ouvrir l’éditeur. Réessayez ou contactez Yesid.', retry: 'Réessayer', privacy: 'Confidentialité', terms: 'Conditions', loadingSite: 'Ouverture de l’éditeur de {site}…', editorTitle: 'Éditeur', siteDescription: 'Modifiez le contenu de {site} sur login.yesid.dev.', contact: 'Contactez Yesid', people: 'Personnes', siteSettings: 'Paramètres du site', switchSite: 'Changer de site', account: 'Mon compte', lightTheme: 'Thème clair', darkTheme: 'Thème sombre', openMenu: 'Menu du compte', closeMenu: 'Fermer le menu' },
    en: { loading: 'Opening your editor…', failed: 'We could not open the editor. Try again or contact Yesid.', retry: 'Try again', privacy: 'Privacy', terms: 'Terms', loadingSite: 'Opening the editor for {site}…', editorTitle: 'Editor', siteDescription: 'Edit {site} content on login.yesid.dev.', contact: 'Contact Yesid', people: 'People', siteSettings: 'Site settings', switchSite: 'Switch sites', account: 'My account', lightTheme: 'Light theme', darkTheme: 'Dark theme', openMenu: 'Account menu', closeMenu: 'Close menu' },
    es: { loading: 'Abriendo tu editor…', failed: 'No pudimos abrir el editor. Inténtalo de nuevo o contacta con Yesid.', retry: 'Intentar de nuevo', privacy: 'Privacidad', terms: 'Condiciones', loadingSite: 'Abriendo el editor de {site}…', editorTitle: 'Editor', siteDescription: 'Edita el contenido de {site} en login.yesid.dev.', contact: 'Contacta con Yesid', people: 'Personas', siteSettings: 'Configuración del sitio', switchSite: 'Cambiar de sitio', account: 'Mi cuenta', lightTheme: 'Tema claro', darkTheme: 'Tema oscuro', openMenu: 'Menú de cuenta', closeMenu: 'Cerrar el menú' }
  };
  const words = translations[lang];
  let siteLabel;
  const root = document.documentElement;
  root.lang = lang;
  const panel = document.createElement('main'); panel.id = 'editor-start';
  const brand = document.createElement('p'); brand.className = 'editor-brand'; brand.textContent = 'yesid.dev';
  const title = document.createElement('h1'); title.textContent = words.loading;
  const status = document.createElement('p'); status.setAttribute('role', 'status'); status.className = 'editor-status';
  const retry = document.createElement('button'); retry.textContent = words.retry; retry.onclick = () => location.reload(); retry.hidden = true;
  const help = document.createElement('a'); help.href = 'https://yesid.dev/contact'; help.textContent = words.contact; help.hidden = true;
  const footer = document.createElement('footer');
  for (const [path, label] of [['privacy', words.privacy], ['terms', words.terms]]) {
    const link = document.createElement('a'); link.href = '/legal/' + path + '?lang=' + lang; link.textContent = label; footer.append(link);
  }
  panel.append(brand, title, status, retry, help, footer); document.body.append(panel);
  let failedState = false;
  function showState(failed = failedState) {
    failedState = failed;
    const sentence = failed ? words.failed : siteLabel ? words.loadingSite.replace('{site}', siteLabel) : words.loading;
    if (title.textContent !== sentence) title.textContent = sentence;
    if (status.textContent !== sentence) status.textContent = sentence;
    retry.hidden = !failed; help.hidden = !failed;
  }
  // Establish the empty live region before the first announcement.
  requestAnimationFrame(() => { if (status.textContent !== title.textContent) status.textContent = title.textContent; });
  const slug = location.pathname.split('/')[1];
  const KEY = 'login.session.' + slug;
  const legacy = 'sveltia-cms.user';
  const storage = globalThis.localStorage;
  storage.removeItem(legacy);
  // Pinned UE's async methods call these synchronous Storage methods at execution time.
  const scoped = new Proxy(storage, { get(target, property) {
    if (['getItem', 'setItem', 'removeItem'].includes(property)) return (key, ...args) => target[property](key === legacy ? KEY : key, ...args);
    if (property === 'clear') return () => target.removeItem(KEY);
    const value = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: scoped });
  const listen = window.addEventListener.bind(window);
  // Sveltia sees same-site events under its fixed key; foreign session events never reach it.
  window.addEventListener = (type, callback, options) => listen(type, type !== 'storage' ? callback : event => {
    if (event.key === legacy || (event.key?.startsWith('login.session.') && event.key !== KEY)) return;
    const mapped = event.key === KEY ? new Proxy(event, { get(target, property) {
      if (property === 'key') return legacy;
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } }) : event;
    if (typeof callback === 'function') callback.call(window, mapped);
    else callback.handleEvent(mapped);
  }, options);
  const signIn = '/?site=' + encodeURIComponent(slug);
  const read = () => {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
  };
  const token = read()?.token;
  const leave = () => { localStorage.removeItem(KEY); location.replace(signIn); };
  const headers = { Authorization: 'Bearer ' + token };
  const nativeFetch = window.fetch.bind(window);
  let editorReady = false;
  let dock;
  let dockItems;
  let fabToggle;
  let fabOpen = false;
  let themeButton;
  let themeLabel;
  function currentTheme() {
    const active = root.dataset?.theme;
    if (active === 'dark' || active === 'light') return active;
    try {
      const saved = storage.getItem('theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch { /* Fall back to media query. */ }
    try {
      return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch { return 'dark'; }
  }
  function brandTitle() {
    return siteLabel ? siteLabel + ' | yesid.dev' : 'yesid.dev';
  }
  function syncEditorBranding(theme) {
    const logoHref = '/login/favicon-' + theme + '.svg';
    const expectedTitle = brandTitle();
    if (document.title === 'Sveltia CMS' || document.title.endsWith(' – Sveltia CMS')) {
      const nextTitle = document.title.replace(/Sveltia CMS$/, expectedTitle);
      if (document.title !== nextTitle) document.title = nextTitle;
    }
    if (typeof document.querySelectorAll !== 'function') return;
    for (const img of document.querySelectorAll('img.logo')) {
      const src = img.getAttribute ? (img.getAttribute('src') || '') : (img.src || '');
      if (src.startsWith('data:image/svg+xml') || src.startsWith('/login/favicon-')) {
        if (src !== logoHref) {
          if (typeof img.setAttribute === 'function') img.setAttribute('src', logoHref);
          else img.src = logoHref;
        }
        const next = img.nextElementSibling;
        if (next && next.tagName === 'H1' && typeof img.setAttribute === 'function' && img.getAttribute('data-yesid-entrance-logo') !== 'true') {
          img.setAttribute('data-yesid-entrance-logo', 'true');
        }
      }
    }
    for (const heading of document.querySelectorAll('img.logo ~ h1')) {
      if ((heading.textContent || '').trim() === 'Sveltia CMS') {
        heading.textContent = expectedTitle;
      }
    }
  }
  function syncChromeTheme(theme) {
    const href = '/login/favicon-' + theme + '.svg';
    if (typeof document.querySelectorAll === 'function') {
      for (const icon of document.querySelectorAll('link[rel="icon"]')) {
        if (icon.getAttribute ? icon.getAttribute('href') !== href : icon.href !== href) icon.href = href;
      }
    } else if (typeof document.querySelector === 'function') {
      const icon = document.querySelector('link[rel="icon"]');
      if (icon) icon.href = href;
    }
    if (typeof document.querySelector === 'function') {
      const surface = document.querySelector('meta[name="theme-color"]');
      if (surface) surface.content = theme === 'dark' ? '#141414' : '#F3F6FB';
    }
    syncEditorBranding(theme);
  }
  function saveThemePreference(theme) {
    try {
      storage.setItem('theme', theme);
      const stored = JSON.parse(storage.getItem('sveltia-cms.prefs') || '{}');
      const prefs = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
      if (prefs.theme !== theme) storage.setItem('sveltia-cms.prefs', JSON.stringify({ ...prefs, theme }));
    } catch { /* Keep the active page theme even when preference storage is blocked. */ }
  }
  function updateThemeButton() {
    const active = currentTheme();
    syncChromeTheme(active);
    if (!themeButton) return;
    const next = active === 'dark' ? 'light' : 'dark';
    const label = next === 'light' ? words.lightTheme : words.darkTheme;
    if (themeLabel) themeLabel.textContent = label;
    themeButton.title = label;
    themeButton.setAttribute('aria-label', label);
    themeButton.setAttribute('data-next-theme', next);
  }
  function toggleTheme() {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    if (root.dataset) {
      root.dataset.theme = next;
      root.dataset.autoTheming = 'false';
    }
    saveThemePreference(next);
    updateThemeButton();
  }
  function setFabOpen(open) {
    fabOpen = open;
    if (dock) dock.setAttribute('data-open', open ? 'true' : 'false');
    if (fabToggle) {
      const label = open ? words.closeMenu : words.openMenu;
      fabToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      fabToggle.setAttribute('aria-label', label);
      fabToggle.title = label;
    }
  }
  function syncEditorLinks() {
    const hidden = ENTRY_HASH.test(location.hash);
    if (hidden && fabOpen) setFabOpen(false);
    if (dock) dock.hidden = !editorReady || hidden;
  }
  function createDockItem(tag, className, label) {
    const item = document.createElement(tag);
    item.className = className;
    const icon = document.createElement('span');
    icon.className = 'login-dock-icon';
    icon.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'login-dock-label';
    text.textContent = label;
    item.append(icon, text);
    return { item, text };
  }
  function addDockLink(href, className, label, withTitle = false) {
    const { item } = createDockItem('a', className, label);
    item.href = href;
    if (withTitle) item.title = label;
    // Sveltia's body mousedown handler forces target="_blank" on links outside its editor pathname; keep Login <-> CMS in the same tab.
    item.addEventListener('mousedown', event => { event.stopPropagation(); });
    dockItems.append(item);
  }
  function buildDock(showPeople) {
    dock = document.createElement('div');
    dock.className = 'login-dock';
    dock.hidden = true;
    dock.setAttribute('data-open', 'false');
    dockItems = document.createElement('div');
    dockItems.className = 'login-dock-items';
    dockItems.id = 'login-dock-items';

    const theme = createDockItem('button', 'login-theme', '');
    theme.item.type = 'button';
    theme.item.onclick = toggleTheme;
    themeButton = theme.item;
    themeLabel = theme.text;
    updateThemeButton();
    dockItems.append(themeButton);

    addDockLink('/account?site=' + encodeURIComponent(slug) + '&lang=' + lang, 'login-account', words.account);
    addDockLink('/' + encodeURIComponent(slug) + '/settings?lang=' + lang, 'login-settings', words.siteSettings, true);
    addDockLink('/?site=' + encodeURIComponent(slug) + '&switch=1&lang=' + lang, 'login-switch', words.switchSite);
    if (showPeople) addDockLink('/' + encodeURIComponent(slug) + '/people?lang=' + lang, 'login-people', words.people, true);

    fabToggle = document.createElement('button');
    fabToggle.type = 'button';
    fabToggle.className = 'login-fab-toggle';
    fabToggle.setAttribute('aria-controls', 'login-dock-items');
    fabToggle.onclick = () => { setFabOpen(!fabOpen); };
    setFabOpen(false);

    dock.append(dockItems, fabToggle);
    document.body.append(dock);

    if (typeof document.addEventListener === 'function') {
      document.addEventListener('click', (event) => {
        if (fabOpen && dock && typeof dock.contains === 'function' && !dock.contains(event.target)) setFabOpen(false);
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && fabOpen) {
          setFabOpen(false);
          if (typeof fabToggle.focus === 'function') fabToggle.focus();
        }
      });
    }
    if (typeof MutationObserver === 'function') {
      new MutationObserver(() => {
        const active = root.dataset?.theme;
        if (active !== 'dark' && active !== 'light') return;
        try {
          if (root.dataset?.autoTheming === 'false' && storage.getItem('theme') !== active) {
            storage.setItem('theme', active);
          }
        } catch { /* Ignore blocked storage. */ }
        updateThemeButton();
      }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
      // Sveltia appends its own <link rel="icon"> and sets <title> after mount; keep tab icons, title and entrance/error branding aligned with yesid.dev.
      if (document.head) {
        new MutationObserver(() => { syncChromeTheme(currentTheme()); }).observe(document.head, { childList: true, subtree: true, characterData: true });
      }
      if (document.body) {
        let brandScheduled = false;
        const scheduleBranding = () => {
          if (brandScheduled) return;
          if (typeof requestAnimationFrame === 'function') {
            brandScheduled = true;
            requestAnimationFrame(() => {
              brandScheduled = false;
              syncEditorBranding(currentTheme());
            });
          } else {
            syncEditorBranding(currentTheme());
          }
        };
        new MutationObserver((records) => {
          for (const record of records) {
            if (!record.addedNodes) continue;
            for (const node of record.addedNodes) {
              if (node && node.nodeType === 1) {
                scheduleBranding();
                return;
              }
            }
          }
        }).observe(document.body, { childList: true, subtree: true });
      }
    }
  }
  async function validate() {
    try {
      const [sessionRes, sitesRes] = await Promise.all([
        nativeFetch('/auth/api/get-session', { headers }),
        nativeFetch('/auth/sites', { headers })
      ]);
      if (!sessionRes.ok) {
        if (sessionRes.status === 401) leave();
        else throw Error('Connexion indisponible. Rechargez la page.');
        return;
      }
      if (!(await sessionRes.json())?.session) { leave(); return; }
      if (sitesRes.status === 401) { leave(); return; }
      if (!sitesRes.ok) throw Error('Sites indisponibles. Rechargez la page.');
      const site = (await sitesRes.json()).find(site => site.slug === slug);
      if (!site) { location.replace('/'); return; }
      if (typeof site.label === 'string' && site.label) {
        siteLabel = site.label;
        document.title = siteLabel + ' | ' + words.editorTitle + ' | yesid.dev';
        if (typeof document.querySelector === 'function') {
          const description = document.querySelector('meta[name="description"]');
          if (description) description.content = words.siteDescription.replace('{site}', siteLabel);
        }
        showState();
      }
      buildDock(site.role === 'owner' || site.role === 'it');
      // Over an open entry floating controls would cover the form, so one listener toggles the dock.
      window.addEventListener('hashchange', syncEditorLinks);
      syncEditorLinks();
      return true;
    } catch { showState(true); return; }
  }
  let leaving = false;
  let nextAttempt = 0;
  async function signOut() {
    if (leaving || Date.now() < nextAttempt || read()?.token) return;
    leaving = true;
    try {
      const response = await nativeFetch('/auth/api/sign-out', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
      if (!response.ok) throw Error('Déconnexion impossible. Nouvelle tentative en cours.');
      location.replace('/');
    } catch {
      leaving = false;
      nextAttempt = Date.now() + 5000;
      showState(true);
    }
  }
  async function start() {
    if (!token) { leave(); return; }
    if (!await validate()) return;
    // Align Sveltia's initial theme with an explicit login.yesid.dev choice before Sveltia reads prefs.
    try {
      const saved = storage.getItem('theme');
      if (saved === 'dark' || saved === 'light') saveThemePreference(saved);
    } catch { /* Ignore blocked storage. */ }
    const managedTranslate = root.dataset?.translate === 'managed';
    // Non-secret sentinel matching Sveltia's Gemini key format so built-in Translate works without a user key.
    const MANAGED_GEMINI_KEY = 'AQ.yesid-managed-translation-proxy';
    const GEMINI_GENERATE_PATH = /^\/v1beta\/models\/[^/]+:generateContent$/;
    try {
      const stored = JSON.parse(storage.getItem('sveltia-cms.prefs') || '{}');
      const prefs = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
      const apiKeys = prefs.apiKeys && typeof prefs.apiKeys === 'object' && !Array.isArray(prefs.apiKeys) ? { ...prefs.apiKeys } : {};
      if (managedTranslate) {
        const nextKey = typeof apiKeys['google-ai'] === 'string' && apiKeys['google-ai'].trim() ? apiKeys['google-ai'] : MANAGED_GEMINI_KEY;
        if (prefs.defaultTranslationService !== 'google-ai' || apiKeys['google-ai'] !== nextKey) {
          apiKeys['google-ai'] = nextKey;
          storage.setItem('sveltia-cms.prefs', JSON.stringify({ ...prefs, defaultTranslationService: 'google-ai', apiKeys }));
        }
      } else if (apiKeys['google-ai'] === MANAGED_GEMINI_KEY) {
        delete apiKeys['google-ai'];
        storage.setItem('sveltia-cms.prefs', JSON.stringify({ ...prefs, apiKeys }));
      }
    } catch { /* Ignore blocked storage. */ }
    // Storage events cover other tabs; polling also observes Sveltia's same-tab writes and clear().
    setInterval(signOut, 500);
    window.addEventListener('storage', signOut);
    const config = '/' + slug + '/config.yml';
    const translateEndpoint = '/' + slug + '/api/translate';
    const localePattern = new RegExp('^https://unpkg\\.com/@sveltia/cms@' + SVELTIA_VERSION.replaceAll('.', '\\.') + '/locales/(fr|es-CO|en-CA)\\.json$');
    window.fetch = async (...args) => {
      const url = new URL(args[0] instanceof Request ? args[0].url : args[0], location.href);
      const locale = url.href.match(localePattern)?.[1];
      if (locale) return nativeFetch('/editor/locales/' + locale + '.json', { signal: args[1]?.signal });
      // Update discovery is deliberately pinned, with no third-party request or CSP exception.
      if (url.href === 'https://unpkg.com/@sveltia/cms/package.json') return new Response(JSON.stringify({ version: SVELTIA_VERSION }), { headers: { 'Content-Type': 'application/json' } });
      if (managedTranslate && url.origin === 'https://generativelanguage.googleapis.com' && GEMINI_GENERATE_PATH.test(url.pathname)) {
        const body = args[1]?.body ?? (args[0] instanceof Request ? await args[0].clone().text() : undefined);
        const signal = args[1]?.signal ?? (args[0] instanceof Request ? args[0].signal : undefined);
        const response = await nativeFetch(translateEndpoint, {
          method: 'POST',
          headers: { Authorization: headers.Authorization, 'Content-Type': 'application/json' },
          body,
          ...(signal ? { signal } : {})
        });
        if (response.status === 401) {
          leaving = true;
          leave();
        }
        return response;
      }
      const own = url.origin === location.origin;
      // Sveltia loads its configuration without a session, and only Members may read it.
      if (own && url.pathname === config) {
        const sent = new Headers(args[1]?.headers ?? (args[0] instanceof Request ? args[0].headers : undefined));
        sent.set('Authorization', headers.Authorization);
        args = [args[0], { ...args[1], headers: sent }];
      }
      const response = await nativeFetch(...args);
      if (own && (url.pathname === config || url.pathname.startsWith('/' + slug + '/api/')) && response.status === 401) {
        leaving = true;
        leave();
      }
      return response;
    };
    const script = document.createElement('script');
    script.src = '/editor/sveltia-cms.js';
    script.onerror = () => { showState(true); };
    script.onload = () => {
      document.getElementById('editor-start')?.remove();
      editorReady = true;
      syncEditorLinks();
    };
    document.body.append(script);
  }
  start();
}
