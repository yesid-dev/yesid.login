import type { Locale } from '../copy.ts';
import type { EditorWords } from './copy.ts';

export interface StartScreen {
  /** Says which Site is opening, once the Worker named it. */
  opening(site: string): void;
  /** Offers another try and a way to reach Yesid. A failure stays until the page reloads. */
  fail(): void;
  remove(): void;
}

/** What shows until Sveltia is ready, in one live region that screen readers follow. */
export function createStartScreen(words: EditorWords, lang: Locale): StartScreen {
  const add = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>) => Object.assign(document.createElement(tag), props);
  const panel = add('main', { id: 'editor-start' }), title = add('h1', { textContent: words.loading });
  const status = add('p', { className: 'editor-status' });
  status.setAttribute('role', 'status');
  const retry = add('button', { textContent: words.retry, onclick: () => location.reload(), hidden: true });
  const help = add('a', { href: 'https://yesid.dev/contact', textContent: words.contact, hidden: true });
  const footer = add('footer', {});
  for (const [path, label] of [['privacy', words.privacy], ['terms', words.terms]]) footer.append(add('a', { href: `/legal/${path}?lang=${lang}`, textContent: label }));
  panel.append(add('p', { className: 'editor-brand', textContent: 'yesid.dev' }), title, status, retry, help, footer);
  document.body.append(panel);
  // Establish the empty live region before the first announcement.
  requestAnimationFrame(() => { if (status.textContent !== title.textContent) status.textContent = title.textContent; });

  let failed = false;
  const say = (sentence: string) => {
    if (title.textContent !== sentence) title.textContent = sentence;
    if (status.textContent !== sentence) status.textContent = sentence;
  };
  return {
    opening(site) { if (!failed) say(words.loadingSite.replace('{site}', site)); },
    fail() { failed = true; say(words.failed); retry.hidden = false; help.hidden = false; },
    remove() { panel.remove(); }
  };
}
