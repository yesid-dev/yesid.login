{
  const SVELTIA_VERSION = '0.261.0';
  const ENTRY_HASH = /^#\/collections\/[^/]+\/(?:entries|new)(?:\/|$)/;
  let storedLanguage = 'fr';
  try { storedLanguage = localStorage.getItem('login.language') || 'fr'; } catch { /* Default language. */ }
  const lang = ['fr', 'en', 'es'].includes(storedLanguage) ? storedLanguage : 'fr';
  const translations = {
    fr: { loading: 'Ouverture de votre éditeur…', failed: 'Impossible d’ouvrir l’éditeur. Réessayez ou contactez Yesid.', retry: 'Réessayer', privacy: 'Confidentialité', terms: 'Conditions', loadingSite: 'Ouverture de l’éditeur de {site}…', editorTitle: 'Éditeur', contact: 'Contactez Yesid', people: 'Personnes', switchSite: 'Changer de site', account: 'Mon compte' },
    en: { loading: 'Opening your editor…', failed: 'We could not open the editor. Try again or contact Yesid.', retry: 'Try again', privacy: 'Privacy', terms: 'Terms', loadingSite: 'Opening the editor for {site}…', editorTitle: 'Editor', contact: 'Contact Yesid', people: 'People', switchSite: 'Switch sites', account: 'My account' },
    es: { loading: 'Abriendo tu editor…', failed: 'No pudimos abrir el editor. Inténtalo de nuevo o contacta con Yesid.', retry: 'Intentar de nuevo', privacy: 'Privacidad', terms: 'Condiciones', loadingSite: 'Abriendo el editor de {site}…', editorTitle: 'Editor', contact: 'Contacta con Yesid', people: 'Personas', switchSite: 'Cambiar de sitio', account: 'Mi cuenta' }
  };
  const words = translations[lang];
  let siteLabel;
  document.documentElement.lang = lang;
  const panel = document.createElement('main'); panel.id = 'editor-start';
  const title = document.createElement('h1'); title.textContent = words.loading;
  const status = document.createElement('p'); status.setAttribute('role', 'status'); status.className = 'editor-status';
  const retry = document.createElement('button'); retry.textContent = words.retry; retry.onclick = () => location.reload(); retry.hidden = true;
  const help = document.createElement('a'); help.href = 'https://yesid.dev/contact'; help.textContent = words.contact; help.hidden = true;
  const footer = document.createElement('footer');
  for (const [path, label] of [['privacy', words.privacy], ['terms', words.terms]]) {
    const link = document.createElement('a'); link.href = '/legal/' + path + '?lang=' + lang; link.textContent = label; footer.append(link);
  }
  panel.append(title, status, retry, help, footer); document.body.append(panel);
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
  const editorLinks = [];
  function syncEditorLinks() {
    const hidden = ENTRY_HASH.test(location.hash);
    for (const link of editorLinks) link.hidden = hidden;
  }
  function addEditorLink(href, className, label, withTitle = false) {
    const link = document.createElement('a');
    link.href = href;
    link.className = className;
    link.textContent = label;
    if (withTitle) link.title = label; // Preserves the name when the phone layout shows only the icon.
    // Sveltia's body mousedown handler forces target="_blank" on links outside its editor pathname; keep Login <-> CMS in the same tab.
    link.addEventListener('mousedown', event => { event.stopPropagation(); });
    editorLinks.push(link);
    document.body.append(link);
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
        document.title = siteLabel + ' | ' + words.editorTitle;
        showState();
      }
      if (site.role === 'owner' || site.role === 'it') {
        addEditorLink('/' + encodeURIComponent(slug) + '/people?lang=' + lang, 'login-people', words.people, true);
      }
      addEditorLink('/?site=' + encodeURIComponent(slug) + '&switch=1&lang=' + lang, 'login-switch', words.switchSite);
      addEditorLink('/account?site=' + encodeURIComponent(slug) + '&lang=' + lang, 'login-account', words.account);
      // Over an open entry floating links would cover the form, so one listener toggles them all.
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
    // Storage events cover other tabs; polling also observes Sveltia's same-tab writes and clear().
    setInterval(signOut, 500);
    window.addEventListener('storage', signOut);
    const config = '/' + slug + '/config.yml';
    const localePattern = new RegExp('^https://unpkg\\.com/@sveltia/cms@' + SVELTIA_VERSION.replaceAll('.', '\\.') + '/locales/(fr|es-CO|en-CA)\\.json$');
    window.fetch = async (...args) => {
      const url = new URL(args[0] instanceof Request ? args[0].url : args[0], location.href);
      const locale = url.href.match(localePattern)?.[1];
      if (locale) return nativeFetch('/editor/locales/' + locale + '.json', { signal: args[1]?.signal });
      // Update discovery is deliberately pinned, with no third-party request or CSP exception.
      if (url.href === 'https://unpkg.com/@sveltia/cms/package.json') return new Response(JSON.stringify({ version: SVELTIA_VERSION }), { headers: { 'Content-Type': 'application/json' } });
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
    script.onload = () => { document.getElementById('editor-start')?.remove(); };
    document.body.append(script);
  }
  start();
}
