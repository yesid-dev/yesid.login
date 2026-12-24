/**
 * Opens the Editor for one Site: checks the session and membership before Sveltia loads, gives Sveltia the Site's
 * session, and puts Login's menu beside it. Built to `public/editor/boot.js` by `bun run build:login`.
 */
import { defaultLocale } from '../../src/shared.ts';
import { forgetToken, managesPeople, savedToken, signInAddress, type SessionSite } from '../session.ts';
import { editorCopy } from './copy.ts';
import { alignTheme, createDock } from './dock.ts';
import { createStartScreen } from './screen.ts';
import { answerRequests, isolateUser, onUserCleared, prepareTranslation } from './sveltia.ts';

function storedLanguage(): string | null { try { return localStorage.getItem('login.language'); } catch { return null; } }
const lang = defaultLocale(storedLanguage()), words = editorCopy[lang];
document.documentElement.lang = lang;
const screen = createStartScreen(words, lang);
const slug = location.pathname.split('/')[1] ?? '', scope = { site: slug };
const { storage, listen } = isolateUser(scope);
const token = savedToken(storage, scope), authorization = 'Bearer ' + token, send = window.fetch.bind(window);

let leaving = false;
function signInAgain() { leaving = true; forgetToken(storage, scope); location.replace(signInAddress(scope)); }

/** The Site this session may edit, or undefined once the page is leaving or has said why it cannot open. */
async function openSite(): Promise<SessionSite | undefined> {
  if (!token) { signInAgain(); return undefined; }
  try {
    const response = await send('/auth/session', { headers: { Authorization: authorization } });
    if (response.status === 401 || response.status === 403) { signInAgain(); return undefined; }
    if (!response.ok) throw Error();
    const site = (await response.json() as { sites: SessionSite[] }).sites.find(item => item.slug === slug);
    if (!site) location.replace('/');
    return site;
  } catch { screen.fail(); return undefined; }
}

let nextAttempt = 0;
async function signOut() {
  if (leaving || Date.now() < nextAttempt) return;
  leaving = true;
  try {
    const response = await send('/auth/api/sign-out', { method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: '{}' });
    if (!response.ok) throw Error();
    location.replace('/');
  } catch { leaving = false; nextAttempt = Date.now() + 5000; screen.fail(); }
}

async function start() {
  const site = await openSite();
  if (!site) return;
  if (site.label) {
    document.title = `${site.label} | ${words.editorTitle} | yesid.dev`;
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (description) description.content = words.siteDescription.replace('{site}', site.label);
    screen.opening(site.label);
  }
  const dock = createDock({ slug, lang, words, siteLabel: site.label, managesPeople: managesPeople(site), storage });
  const managedTranslation = document.documentElement.dataset.translate === 'managed';
  alignTheme(storage);
  prepareTranslation(storage, managedTranslation);
  onUserCleared(storage, scope, listen, () => void signOut());
  answerRequests({ slug, authorization, managedTranslation, send, onEnded: signInAgain });
  const script = document.createElement('script');
  script.src = '/editor/sveltia-cms.js';
  script.onerror = () => screen.fail();
  script.onload = () => { screen.remove(); dock.show(); };
  document.body.append(script);
}
void start();
