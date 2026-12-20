import tokens from '@yesid/tokens/tokens.json';
import type { Env } from '../../env.ts';
import { defaultLocale, escapeHtml, type Locale } from '../../shared.ts';

type Token = { $value?: string; value?: string };
const palette = tokens.color as unknown as Record<'dark' | 'light' | 'brand', Record<string, Token>>;
const colour = (token: Token) => (token.$value ?? token.value) as string;

export type EmailTheme = 'light' | 'dark';
export type EmailLanguage = Locale;
export type CodePurpose = 'sign-in' | 'account' | 'security';
export interface Email { subject: string; html: string; text: string }
export interface MailPayload { to: string; subject: string; text: string; html?: string }
export const emailLanguage = defaultLocale;
export const emailTheme = (value: unknown): EmailTheme => value === 'light' ? 'light' : 'dark';

interface EmailPalette {
  canvas: string;
  card: string;
  tile: string;
  border: string;
  borderSubtle: string;
  ink: string;
  inkSoft: string;
  inkMuted: string;
  primary: string;
  primaryInk: string;
  accentText: string;
  accentSurface: string;
}

const colours = (theme: EmailTheme): EmailPalette => ({
  canvas: colour(palette[theme].background),
  card: colour(palette[theme].card),
  tile: colour(palette[theme].muted),
  border: colour(palette[theme].border),
  borderSubtle: colour(palette[theme]['border-subtle']),
  ink: colour(palette[theme].foreground),
  inkSoft: colour(palette[theme]['secondary-foreground']),
  inkMuted: colour(palette[theme]['muted-foreground']),
  primary: colour(palette[theme].primary),
  primaryInk: theme === 'dark' ? colour(palette.brand['signage-bg']) : colour(palette.brand.reflective),
  accentText: colour(palette[theme]['accent-text']),
  accentSurface: colour(palette[theme]['accent-surface'])
});

const darkPalette = colours('dark');
const hazard = { yellow: colour(palette.brand.accent), black: colour(palette.brand['hazard-b']) };
const SANS = "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "'JetBrains Mono',ui-monospace,Menlo,Consolas,monospace";

interface EmailDetailRow {
  label: string;
  value: string;
  mono?: boolean;
}

interface EmailDocumentSpec {
  locale: EmailLanguage;
  mode: EmailTheme | 'adaptive';
  title: string;
  preheader?: string;
  badge?: string;
  codeBlock?: string;
  paragraphs?: readonly string[];
  callout?: string;
  details?: readonly EmailDetailRow[];
  cta?: { label: string; href: string };
}

const codeWords = {
  fr: { badge: 'Connexion', subject: 'Votre code de connexion :', title: 'Votre code de connexion', note: 'Entrez ce code sur la page de connexion. Il expire dans 5 minutes. Si vous n’avez rien demandé, ignorez ce message.' },
  en: { badge: 'Sign-in', subject: 'Your sign-in code:', title: 'Your sign-in code', note: 'Enter this code on the sign-in page. It expires in 5 minutes. If you did not request it, ignore this message.' },
  es: { badge: 'Acceso', subject: 'Tu código de inicio de sesión:', title: 'Tu código de inicio de sesión', note: 'Escribe este código en la página de inicio de sesión. Vence en 5 minutos. Si no lo solicitaste, ignora este mensaje.' }
};
const accountWords = {
  fr: { badge: 'Compte', subject: 'Votre code pour changer de courriel :', title: 'Votre code pour changer de courriel', note: 'Entrez ce code sur la page Changer mon courriel. Il expire dans 5 minutes. Ne le communiquez à personne. Si vous n’avez pas demandé ce changement, ignorez ce message.' },
  en: { badge: 'Account', subject: 'Your code to change your email:', title: 'Your code to change your email', note: 'Enter this code on the Change my email page. It expires in 5 minutes. Never share it. If you did not ask for this change, ignore this message.' },
  es: { badge: 'Cuenta', subject: 'Tu código para cambiar tu correo:', title: 'Tu código para cambiar tu correo', note: 'Escribe este código en la página Cambiar mi correo. Vence en 5 minutos. No lo compartas. Si no pediste este cambio, ignora este mensaje.' }
};
const securityWords = {
  fr: { badge: 'Sécurité', subject: 'Votre code de sécurité :', title: 'Votre code de sécurité', note: 'Entrez ce code sur votre page Compte pour confirmer que c’est bien vous. Il expire dans 5 minutes. Ne le communiquez à personne. Si vous n’avez rien demandé, ignorez ce message.' },
  en: { badge: 'Security', subject: 'Your security code:', title: 'Your security code', note: 'Enter this code on your Account page to confirm it is you. It expires in 5 minutes. Never share it. If you did not request it, ignore this message.' },
  es: { badge: 'Seguridad', subject: 'Tu código de seguridad:', title: 'Tu código de seguridad', note: 'Escribe este código en tu página Cuenta para confirmar que eres tú. Vence en 5 minutos. No lo compartas. Si no lo solicitaste, ignora este mensaje.' }
};
const purposeWords = { 'sign-in': codeWords, account: accountWords, security: securityWords };

export function passcodeEmail(code: string, language: EmailLanguage = 'fr', theme: EmailTheme = 'dark', purpose: CodePurpose = 'sign-in'): Email {
  if (!/^\d{6}$/.test(code)) throw new Error('A passcode must be six digits');
  const resolvedTheme = emailTheme(theme);
  const lang = emailLanguage(language);
  const words = (purposeWords[purpose] ?? codeWords)[lang];
  return {
    subject: `${words.subject} ${code}`,
    text: `${words.title}\n\n${code}\n\n${words.note}\n\nlogin.yesid.dev\n`,
    html: renderEmailDocument({
      locale: lang,
      mode: resolvedTheme,
      title: words.title,
      preheader: `${code} - ${words.note}`,
      badge: words.badge,
      codeBlock: code,
      paragraphs: [words.note]
    })
  };
}

export function welcomeEmail(label: string, slug: string, language: EmailLanguage): Email {
  const lang = emailLanguage(language);
  const words = {
    fr: { badge: 'Invitation', subjectPrefix: 'Accès à l’éditeur de', intro: 'Vous pouvez maintenant modifier', action: 'Ouvrir l’éditeur' },
    en: { badge: 'Invitation', subjectPrefix: 'Access to the editor for', intro: 'You can now edit', action: 'Open the editor' },
    es: { badge: 'Invitación', subjectPrefix: 'Acceso al editor de', intro: 'Ya puedes editar', action: 'Abrir el editor' }
  }[lang];
  const url = `https://login.yesid.dev/${encodeURIComponent(slug)}/`;
  const note = {
    fr: 'Connectez-vous avec cette adresse courriel. Nous vous enverrons un code à 6 chiffres. Aucun mot de passe requis. Connectez-vous dans les 7 jours. Ignorez ce message si vous ne l’attendiez pas.',
    en: 'Sign in with this email address. We will send you a 6-digit code. No password needed. Sign in within 7 days. Ignore this message if you were not expecting it.',
    es: 'Inicia sesión con este correo. Te enviaremos un código de 6 dígitos. No necesitas contraseña. Inicia sesión dentro de 7 días. Ignora este mensaje si no lo esperabas.'
  }[lang];
  const subject = `${words.subjectPrefix} ${label}`;
  const headline = `${words.intro} ${label}`;
  return {
    subject,
    text: `${headline}.\n${note}\n${url}\n`,
    html: renderEmailDocument({
      locale: lang,
      mode: 'adaptive',
      title: subject,
      preheader: `${headline}. ${note}`,
      badge: words.badge,
      paragraphs: [`${headline}.`, note],
      cta: { label: words.action, href: url }
    })
  };
}

export function emailChangedEmail(language: EmailLanguage): Email {
  const lang = emailLanguage(language);
  const { badge, subject, note } = {
    fr: { badge: 'Sécurité', subject: 'Courriel modifié', note: 'L’adresse courriel de votre compte a changé. Si vous n’avez pas demandé ce changement, contactez la personne responsable de votre site.' },
    en: { badge: 'Security', subject: 'Email changed', note: 'Your account email has changed. If you did not request this change, contact the person responsible for your site.' },
    es: { badge: 'Seguridad', subject: 'Correo modificado', note: 'Cambió el correo de tu cuenta. Si no solicitaste este cambio, contacta a la persona responsable de tu sitio.' }
  }[lang];
  return {
    subject,
    text: `${note}\n\nlogin.yesid.dev`,
    html: renderEmailDocument({
      locale: lang,
      mode: 'adaptive',
      title: subject,
      preheader: note,
      badge,
      callout: note
    })
  };
}

const securityNotices = {
  'passkey-added': {
    fr: ['Clé d’accès ajoutée', 'Une clé d’accès a été ajoutée à votre compte. Si ce n’est pas vous, connectez-vous avec un code, retirez-la sur votre page Compte et contactez la personne responsable de votre site.'],
    en: ['Passkey added', 'A passkey was added to your account. If this was not you, sign in with a code, remove it on your Account page and contact the person responsible for your site.'],
    es: ['Llave de acceso agregada', 'Se agregó una llave de acceso a tu cuenta. Si no fuiste tú, inicia sesión con un código, quítala en tu página Cuenta y contacta a la persona responsable de tu sitio.']
  },
  'password-set': {
    fr: ['Mot de passe enregistré', 'Un mot de passe a été enregistré pour votre compte. Si ce n’est pas vous, connectez-vous avec un code, retirez-le sur votre page Compte et contactez la personne responsable de votre site.'],
    en: ['Password saved', 'A password was saved for your account. If this was not you, sign in with a code, remove it on your Account page and contact the person responsible for your site.'],
    es: ['Contraseña guardada', 'Se guardó una contraseña para tu cuenta. Si no fuiste tú, inicia sesión con un código, quítala en tu página Cuenta y contacta a la persona responsable de tu sitio.']
  },
  'two-step-off': {
    fr: ['Vérification en deux étapes désactivée', 'La vérification en deux étapes a été désactivée pour votre compte. Si ce n’est pas vous, contactez la personne responsable de votre site.'],
    en: ['Two-step verification turned off', 'Two-step verification was turned off for your account. If this was not you, contact the person responsible for your site.'],
    es: ['Verificación en dos pasos desactivada', 'Se desactivó la verificación en dos pasos de tu cuenta. Si no fuiste tú, contacta a la persona responsable de tu sitio.']
  },
  'phone-added': {
    fr: ['Numéro de téléphone ajouté', 'Un numéro de téléphone a été ajouté à votre compte pour recevoir des codes par texto. Si ce n’est pas vous, connectez-vous avec un code par courriel, retirez-le sur votre page Compte et contactez la personne responsable de votre site.'],
    en: ['Phone number added', 'A phone number was added to your account for sign-in codes by text message. If this was not you, sign in with an email code, remove it on your Account page and contact the person responsible for your site.'],
    es: ['Número de teléfono agregado', 'Se agregó un número de teléfono a tu cuenta para recibir códigos por mensaje de texto. Si no fuiste tú, inicia sesión con un código por correo, quítalo en tu página Cuenta y contacta a la persona responsable de tu sitio.']
  }
} as const;
export type SecurityNotice = keyof typeof securityNotices;

/** Tells the person's current address about a new way into their account. */
export function securityNoticeEmail(kind: SecurityNotice, language: EmailLanguage): Email {
  const lang = emailLanguage(language);
  const [subject, note] = securityNotices[kind][lang];
  const badge = { fr: 'Sécurité', en: 'Security', es: 'Seguridad' }[lang];
  return {
    subject,
    text: `${note}\n\nlogin.yesid.dev`,
    html: renderEmailDocument({
      locale: lang,
      mode: 'adaptive',
      title: subject,
      preheader: note,
      badge,
      callout: note
    })
  };
}

const connectionWords = {
  fr: {
    badge: 'Application d’IA',
    subject: 'Application d’IA connectée à {site}',
    lead: '{app} ({host}) peut maintenant {access} de {site} en votre nom.',
    read: 'lire le contenu',
    write: 'lire et modifier le contenu',
    note: 'Si ce n’est pas vous, déconnectez-la dans les paramètres du site et contactez la personne responsable de votre site.',
    action: 'Ouvrir les paramètres du site',
    labels: { site: 'Site', app: 'Application', host: 'Hôte', access: 'Accès' }
  },
  en: {
    badge: 'AI app',
    subject: 'AI app connected to {site}',
    lead: '{app} ({host}) can now {access} of {site} on your behalf.',
    read: 'read the content',
    write: 'read and change the content',
    note: 'If this was not you, disconnect it in Site settings and contact the person responsible for your site.',
    action: 'Open site settings',
    labels: { site: 'Site', app: 'App', host: 'Host', access: 'Access' }
  },
  es: {
    badge: 'Aplicación de IA',
    subject: 'Aplicación de IA conectada a {site}',
    lead: '{app} ({host}) ahora puede {access} de {site} en tu nombre.',
    read: 'leer el contenido',
    write: 'leer y cambiar el contenido',
    note: 'Si no fuiste tú, desconéctala en Configuración del sitio y contacta a la persona responsable de tu sitio.',
    action: 'Abrir configuración del sitio',
    labels: { site: 'Sitio', app: 'Aplicación', host: 'Host', access: 'Acceso' }
  }
};

/** Tells the person's address that an AI app was connected to one of their Sites, once per Connection. */
export function connectionNoticeEmail(details: { site: string; slug: string; app: string; host: string; write: boolean }, language: EmailLanguage): Email {
  const lang = emailLanguage(language);
  const words = connectionWords[lang];
  const url = `https://login.yesid.dev/${encodeURIComponent(details.slug)}/settings?lang=${lang}`;
  const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');
  const access = details.write ? words.write : words.read;
  const lead = fill(words.lead, { app: details.app, host: details.host, site: details.site, access });
  const subject = fill(words.subject, { site: details.site });
  return {
    subject,
    text: `${lead}\n${words.note}\n${url}\n`,
    html: renderEmailDocument({
      locale: lang,
      mode: 'adaptive',
      title: subject,
      preheader: lead,
      badge: words.badge,
      paragraphs: [lead, words.note],
      details: [
        { label: words.labels.site, value: details.site },
        { label: words.labels.app, value: details.app },
        { label: words.labels.host, value: details.host, mono: true },
        { label: words.labels.access, value: access }
      ],
      cta: { label: words.action, href: url }
    })
  };
}

export function ownerNoticeEmail(email: string, label: string, slug: string): Email {
  // Owner notices stay French until a recipient language preference exists.
  const url = `https://login.yesid.dev/${encodeURIComponent(slug)}/people`;
  // A sign-in confirms the address for every invitation it has, so this says what it proves, not that they visited this site.
  const note = `${email} a confirmé son adresse et peut maintenant modifier ${label}. Si vous ne reconnaissez pas cette adresse, retirez son accès sur la page Personnes.`;
  return {
    subject: 'Nouvelle personne sur votre site',
    text: `${note}\n${url}`,
    html: renderEmailDocument({
      locale: 'fr',
      mode: 'adaptive',
      title: 'Nouvelle personne',
      preheader: note,
      badge: 'Personnes',
      paragraphs: [note],
      cta: { label: 'Gérer les personnes', href: url }
    })
  };
}

function adaptiveStyles(): string {
  const d = darkPalette;
  return [
    ':root{color-scheme:light dark;supported-color-schemes:light dark;}',
    '@media(prefers-color-scheme:dark){',
    `.mail-canvas{background-color:${d.canvas}!important;color:${d.ink}!important;}`,
    `.mail-card{background-color:${d.card}!important;border-color:${d.border}!important;}`,
    `.mail-tile{background-color:${d.tile}!important;border-color:${d.borderSubtle}!important;}`,
    `.mail-callout{background-color:${d.tile}!important;border-color:${d.borderSubtle}!important;border-left-color:${d.accentText}!important;}`,
    `.mail-ink{color:${d.ink}!important;}`,
    `.mail-soft{color:${d.inkSoft}!important;}`,
    `.mail-muted{color:${d.inkMuted}!important;}`,
    `.mail-rule{border-color:${d.borderSubtle}!important;}`,
    `.mail-badge{background-color:${d.accentSurface}!important;color:${d.accentText}!important;}`,
    `.mail-accent,a.mail-accent{color:${d.primary}!important;}`,
    `.mail-btn{background-color:${d.primary}!important;color:${d.primaryInk}!important;}`,
    `.mail-btn-link{color:${d.primaryInk}!important;}`,
    '}',
    '@media only screen and (max-width:600px){',
    '.mail-outer{padding:20px 12px!important;}',
    '.mail-card-pad{padding:24px 20px!important;}',
    '}'
  ].join('');
}

function renderBadge(label: string, c: EmailPalette): string {
  return `<div style="margin:0 0 16px 0;"><span class="mail-badge" style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:${c.accentSurface};color:${c.accentText};font-family:${MONO};font-size:11px;font-weight:700;line-height:1.3;letter-spacing:0.06em;text-transform:uppercase;">${escapeHtml(label)}</span></div>`;
}

function renderCodeBlock(code: string, c: EmailPalette): string {
  return [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 20px 0;">`,
    `<tr><td align="center" class="mail-tile" style="background-color:${c.tile};border:1px solid ${c.borderSubtle};border-radius:10px;padding:22px 16px;">`,
    `<p class="code mail-ink" style="margin:0;font-family:${MONO};font-size:34px;font-weight:700;letter-spacing:0.24em;padding-left:0.24em;line-height:1.2;color:${c.ink};">${escapeHtml(code)}</p>`,
    `</td></tr></table>`
  ].join('');
}

function renderCallout(text: string, c: EmailPalette): string {
  return [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0 0 0;">`,
    `<tr><td class="mail-callout mail-ink" style="background-color:${c.tile};border:1px solid ${c.borderSubtle};border-left:3px solid ${c.accentText};border-radius:8px;padding:14px 16px;font-family:${SANS};font-size:15px;line-height:1.6;color:${c.ink};">`,
    escapeHtml(text),
    `</td></tr></table>`
  ].join('');
}

function renderDetails(rows: readonly EmailDetailRow[], c: EmailPalette): string {
  if (!rows.length) return '';
  const bodyRows = rows.map((row, idx) => {
    const border = idx > 0 ? `border-top:1px solid ${c.borderSubtle};` : '';
    const ruleClass = idx > 0 ? ' mail-rule' : '';
    const font = row.mono ? MONO : SANS;
    return `<tr><td class="mail-muted${ruleClass}" style="padding:10px 14px 10px 0;${border}font-family:${SANS};font-size:13px;font-weight:600;color:${c.inkMuted};vertical-align:top;white-space:nowrap;width:1%;">${escapeHtml(row.label)}</td><td class="mail-ink${ruleClass}" style="padding:10px 0;${border}font-family:${font};font-size:14px;font-weight:500;color:${c.ink};vertical-align:top;line-height:1.45;word-break:break-word;">${escapeHtml(row.value)}</td></tr>`;
  }).join('');
  return [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="mail-tile" style="margin:20px 0 0 0;background-color:${c.tile};border:1px solid ${c.borderSubtle};border-radius:10px;border-collapse:separate;">`,
    `<tr><td style="padding:6px 16px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">${bodyRows}</table></td></tr></table>`
  ].join('');
}

function renderCta(cta: { label: string; href: string }, c: EmailPalette): string {
  const escapedHref = escapeHtml(cta.href);
  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0 0;">`,
    `<tr><td align="center" class="mail-btn" style="background-color:${c.primary};color:${c.primaryInk};border-radius:8px;">`,
    `<a href="${escapedHref}" class="mail-btn-link" style="display:inline-block;padding:12px 22px;font-family:${SANS};font-size:14px;font-weight:600;color:${c.primaryInk};text-decoration:none;border-radius:8px;line-height:1.2;">${escapeHtml(cta.label)}</a>`,
    `</td></tr></table>`,
    `<div class="mail-muted" style="margin:14px 0 0 0;font-family:${MONO};font-size:12px;line-height:1.5;color:${c.inkMuted};word-break:break-all;"><a href="${escapedHref}" class="mail-accent" style="color:${c.primary};text-decoration:underline;">${escapedHref}</a></div>`
  ].join('');
}

/**
 * Shared transactional HTML email layout powered by `@yesid/tokens/tokens.json`.
 * Table-based, zero external images or assets: fixed light/dark inline theme for
 * sign-in/Account codes (no `<style>` block) and adaptive light+dark mirror for notices.
 */
function renderEmailDocument(spec: EmailDocumentSpec): string {
  const c = colours(spec.mode === 'adaptive' ? 'light' : spec.mode);
  const headTheme = spec.mode === 'adaptive'
    ? `<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><style>${adaptiveStyles()}</style>`
    : `<meta name="color-scheme" content="${spec.mode}"><meta name="supported-color-schemes" content="${spec.mode}">`;
  const preheaderHtml = spec.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${escapeHtml(spec.preheader)}</div>`
    : '';
  const badgeHtml = spec.badge ? renderBadge(spec.badge, c) : '';
  const titleHtml = `<h1 class="mail-ink" style="margin:0;font-family:${SANS};font-size:22px;font-weight:700;line-height:1.3;letter-spacing:-0.02em;color:${c.ink};">${escapeHtml(spec.title)}</h1>`;
  const codeHtml = spec.codeBlock ? renderCodeBlock(spec.codeBlock, c) : '';
  const paragraphsHtml = (spec.paragraphs ?? []).map((text, idx) => {
    const margin = idx === 0 && !spec.codeBlock ? '16px 0 0 0' : idx === 0 ? '0' : '12px 0 0 0';
    return `<p class="mail-soft" style="margin:${margin};font-family:${SANS};font-size:15px;line-height:1.6;color:${c.inkSoft};">${escapeHtml(text)}</p>`;
  }).join('');
  const calloutHtml = spec.callout ? renderCallout(spec.callout, c) : '';
  const detailsHtml = spec.details ? renderDetails(spec.details, c) : '';
  const ctaHtml = spec.cta ? renderCta(spec.cta, c) : '';
  return [
    `<!doctype html><html lang="${spec.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${headTheme}<title>${escapeHtml(spec.title)}</title></head>`,
    `<body class="mail-canvas" style="margin:0;padding:0;background-color:${c.canvas};color:${c.ink};-webkit-font-smoothing:antialiased;">`,
    preheaderHtml,
    `<table class="mail-canvas" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${c.canvas}" style="background-color:${c.canvas};width:100%;">`,
    `<tr><td align="center" class="mail-outer" style="padding:36px 16px;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;width:100%;">`,
    `<tr><td style="padding:0 0 18px 0;text-align:center;">`,
    `<div style="font-family:${MONO};font-size:14px;font-weight:700;letter-spacing:0.01em;line-height:1;">`,
    `<span class="mail-ink" style="color:${c.ink};">yesid</span><span class="mail-accent" style="color:${c.primary};">.</span>`,
    `<span class="mail-muted" style="color:${c.inkMuted};font-weight:400;padding:0 8px;">|</span>`,
    `<span class="mail-muted" style="color:${c.inkMuted};font-weight:500;">login</span>`,
    `</div>`,
    `</td></tr>`,
    `<tr><td class="mail-card" style="background-color:${c.card};border:1px solid ${c.border};border-radius:14px;overflow:hidden;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">`,
    `<tr><td height="6" bgcolor="${hazard.yellow}" style="height:6px;border-radius:13px 13px 0 0;background-color:${hazard.yellow};background-image:repeating-linear-gradient(-45deg,${hazard.yellow} 0 10px,${hazard.black} 10px 20px);font-size:0;line-height:0;">&nbsp;</td></tr>`,
    `<tr><td class="mail-card-pad mail-ink" style="padding:28px 28px 30px 28px;text-align:left;font-family:${SANS};color:${c.ink};">`,
    badgeHtml,
    titleHtml,
    codeHtml,
    paragraphsHtml,
    calloutHtml,
    detailsHtml,
    ctaHtml,
    `</td></tr></table>`,
    `</td></tr>`,
    `<tr><td style="padding:20px 8px 0 8px;text-align:center;">`,
    `<p class="mail-muted" style="margin:0;font-family:${MONO};font-size:12px;line-height:1.5;color:${c.inkMuted};">login.yesid.dev</p>`,
    `</td></tr>`,
    `</table>`,
    `</td></tr></table>`,
    `</body></html>`
  ].join('');
}

/** Sends one message through Resend with address-free failure logs. */
export async function postResend(env: Pick<Env, 'RESEND_API_KEY' | 'EMAIL_FROM'>, payload: MailPayload, label: string, idempotencyKey?: string): Promise<{ ok: true } | { ok: false; status?: number }> {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
      body: JSON.stringify({ from: env.EMAIL_FROM, ...payload })
    });
    if (response.ok) return { ok: true };
    console.error(`${label} refused`, response.status);
    return { ok: false, status: response.status };
  } catch { console.error(`${label} unavailable`); return { ok: false }; }
}
