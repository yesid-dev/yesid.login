import { defaultLocale, escapeHtml, type Locale } from '../../src/shared.ts';
import { LEGAL_UPDATED, privacy, terms, type LegalPage, type LegalSection } from './copy.ts';

export const legalLabels = {
  fr: { contents: 'Dans cette page', privacy: 'Politique de confidentialité', terms: 'Conditions d’utilisation', legal: 'Légal', back: 'Retour à la connexion' },
  en: { contents: 'On this page', privacy: 'Privacy Policy', terms: 'Terms of Use', legal: 'Legal', back: 'Back to sign-in' },
  es: { contents: 'En esta página', privacy: 'Política de privacidad', terms: 'Condiciones de uso', legal: 'Legal', back: 'Volver al inicio de sesión' }
};

export const legalLocale = defaultLocale;
export const escapeLegal = escapeHtml;
export const legalPage = (kind: 'privacy' | 'terms', locale: Locale) => ({ privacy, terms })[kind][locale];
export const legalDate = (locale: Locale) => new Intl.DateTimeFormat(locale, {
  year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'
}).format(new Date(LEGAL_UPDATED + 'T00:00:00Z'));

/** Escape each text fragment, including addresses, before adding the only allowed link markup. */
function linked(text: string): string {
  return text.split(/([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi).map((part, index) => {
    const safe = escapeLegal(part);
    return index % 2 ? `<a href="mailto:${safe}">${safe}</a>` : safe;
  }).join('');
}

function sectionHtml(section: LegalSection, level = 2): string {
  const id = escapeLegal(section.id);
  const paragraphs = (values: readonly string[] = []) => values.map(p => `<p>${linked(p)}</p>`).join('');
  return `<h${level} id="${id}">${escapeLegal(section.heading)}<a data-heading-anchor href="#${id}" aria-labelledby="${id}">#</a></h${level}>`
    + paragraphs(section.paragraphs)
    + (section.list ? `<ul>${section.list.map(item => `<li>${linked(item)}</li>`).join('')}</ul>` : '')
    + paragraphs(section.after)
    + (section.subsections ?? []).map(sub => sectionHtml(sub, level + 1)).join('');
}

export function contents(sections: readonly LegalSection[]): string {
  return `<ul>${sections.map(section => `<li><a href="#${escapeLegal(section.id)}">${escapeLegal(section.heading)}</a>`
    + (section.subsections ? contents(section.subsections) : '') + '</li>').join('')}</ul>`;
}

/** The approved escaped content shared by the ReadingFrame caller and no-JS fallback. */
export const legalIntro = (text: LegalPage) => linked(text.intro);
export const legalBody = (text: LegalPage) => text.sections.map(section => sectionHtml(section)).join('');

/** Shared by the Worker fallback and Svelte; only escaped approved copy enters the HTML. */
export function renderLegal(text: LegalPage, locale: Locale): string {
  const labels = legalLabels[locale];
  return `<main id="main" class="legal-page" tabindex="-1" data-testid="page-legal">
<a href="/?lang=${locale}">${escapeLegal(labels.back)}</a>
<h1 class="legal-title">${escapeLegal(text.title)}</h1>
<article class="article-body" data-testid="legal-body">
<p>${escapeLegal(text.updatedLabel)} <time datetime="${LEGAL_UPDATED}">${legalDate(locale)}</time></p>
<p>${linked(text.intro)}</p>
<nav class="legal-toc" aria-label="${escapeLegal(labels.contents)}"><p>${escapeLegal(labels.contents)}</p>${contents(text.sections)}</nav>
${legalBody(text)}
</article></main>`;
}
