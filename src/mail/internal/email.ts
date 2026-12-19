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

const colours = (theme: EmailTheme) => ({
  background: colour(palette[theme].background), foreground: colour(palette[theme].foreground),
  card: colour(palette[theme].card), muted: colour(palette[theme]['muted-foreground']),
  border: colour(palette[theme]['border-subtle']), accent: colour(palette[theme]['accent-text'])
});
const darkPalette = colours('dark');
const hazard = { yellow: colour(palette.brand.accent), black: colour(palette.brand['hazard-b']) };
const SANS = "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "'JetBrains Mono',ui-monospace,Menlo,Consolas,monospace";

const codeWords = {
  fr: { subject: 'Votre code de connexion :', title: 'Votre code de connexion', note: 'Entrez ce code sur la page de connexion. Il expire dans 5 minutes. Si vous n’avez rien demandé, ignorez ce message.' },
  en: { subject: 'Your sign-in code:', title: 'Your sign-in code', note: 'Enter this code on the sign-in page. It expires in 5 minutes. If you did not request it, ignore this message.' },
  es: { subject: 'Tu código de inicio de sesión:', title: 'Tu código de inicio de sesión', note: 'Escribe este código en la página de inicio de sesión. Vence en 5 minutos. Si no lo solicitaste, ignora este mensaje.' }
};
const accountWords = {
  fr: { subject: 'Votre code pour changer de courriel :', title: 'Votre code pour changer de courriel', note: 'Entrez ce code sur la page Changer mon courriel. Il expire dans 5 minutes. Ne le communiquez à personne. Si vous n’avez pas demandé ce changement, ignorez ce message.' },
  en: { subject: 'Your code to change your email:', title: 'Your code to change your email', note: 'Enter this code on the Change my email page. It expires in 5 minutes. Never share it. If you did not ask for this change, ignore this message.' },
  es: { subject: 'Tu código para cambiar tu correo:', title: 'Tu código para cambiar tu correo', note: 'Escribe este código en la página Cambiar mi correo. Vence en 5 minutos. No lo compartas. Si no pediste este cambio, ignora este mensaje.' }
};

const securityWords = {
  fr: { subject: 'Votre code de sécurité :', title: 'Votre code de sécurité', note: 'Entrez ce code sur votre page Compte pour confirmer que c’est bien vous. Il expire dans 5 minutes. Ne le communiquez à personne. Si vous n’avez rien demandé, ignorez ce message.' },
  en: { subject: 'Your security code:', title: 'Your security code', note: 'Enter this code on your Account page to confirm it is you. It expires in 5 minutes. Never share it. If you did not request it, ignore this message.' },
  es: { subject: 'Tu código de seguridad:', title: 'Tu código de seguridad', note: 'Escribe este código en tu página Cuenta para confirmar que eres tú. Vence en 5 minutos. No lo compartas. Si no lo solicitaste, ignora este mensaje.' }
};
const purposeWords = { 'sign-in': codeWords, account: accountWords, security: securityWords };

export function passcodeEmail(code: string, language: EmailLanguage = 'fr', theme: EmailTheme = 'dark', purpose: CodePurpose = 'sign-in'): Email {
  if (!/^\d{6}$/.test(code)) throw new Error('A passcode must be six digits');
  const resolvedTheme = emailTheme(theme), c = colours(resolvedTheme), text = (purposeWords[purpose] ?? codeWords)[emailLanguage(language)];
  return {
    subject: `${text.subject} ${code}`,
    text: `${text.title}\n\n${code}\n\n${text.note}\n\nlogin.yesid.dev\n`,
    html: emailShell(text.title, `<p class="code" style="font-family:${MONO};font-size:32px;font-weight:700;letter-spacing:9px;background-color:${c.card};border:1px solid ${c.border};border-radius:8px;padding:22px 12px;text-align:center;">${code}</p><p>${text.note}</p>`, language, resolvedTheme)
  };
}

export function welcomeEmail(label: string, slug: string, language: EmailLanguage): Email {
  const words = { fr: ['Accès à l’éditeur de', 'Vous pouvez maintenant modifier', 'Ouvrir l’éditeur'], en: ['Access to the editor for', 'You can now edit', 'Open the editor'], es: ['Acceso al editor de', 'Ya puedes editar', 'Abrir el editor'] }[language];
  const url = `https://login.yesid.dev/${encodeURIComponent(slug)}/`;
  const note = {
    fr: 'Connectez-vous avec cette adresse courriel. Nous vous enverrons un code à 6 chiffres. Aucun mot de passe requis. Connectez-vous dans les 7 jours. Ignorez ce message si vous ne l’attendiez pas.',
    en: 'Sign in with this email address. We will send you a 6-digit code. No password needed. Sign in within 7 days. Ignore this message if you were not expecting it.',
    es: 'Inicia sesión con este correo. Te enviaremos un código de 6 dígitos. No necesitas contraseña. Inicia sesión dentro de 7 días. Ignora este mensaje si no lo esperabas.'
  }[language];
  return { subject: `${words[0]} ${label}`, text: `${words[1]} ${label}.\n${note}\n${url}\n`, html: emailShell(`${words[1]} ${label}`, `<p>${words[1]} ${escapeHtml(label)}.</p><p>${note}</p><a href="${url}">${words[2]}</a>`, language, 'adaptive') };
}

export function emailChangedEmail(language: EmailLanguage): Email {
  const [subject, note] = {
    fr: ['Courriel modifié', 'L’adresse courriel de votre compte a changé. Si vous n’avez pas demandé ce changement, contactez la personne responsable de votre site.'],
    en: ['Email changed', 'Your account email has changed. If you did not request this change, contact the person responsible for your site.'],
    es: ['Correo modificado', 'Cambió el correo de tu cuenta. Si no solicitaste este cambio, contacta a la persona responsable de tu sitio.']
  }[language];
  return { subject, text: `${note}\n\nlogin.yesid.dev`, html: emailShell(subject, `<p>${note}</p>`, language, 'adaptive') };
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
  const [subject, note] = securityNotices[kind][language];
  return { subject, text: `${note}\n\nlogin.yesid.dev`, html: emailShell(subject, `<p>${note}</p>`, language, 'adaptive') };
}

const connectionWords = {
  fr: { subject: 'Application d’IA connectée à {site}', lead: '{app} ({host}) peut maintenant {access} de {site} en votre nom.', read: 'lire le contenu', write: 'lire et modifier le contenu',
    note: 'Si ce n’est pas vous, déconnectez-la dans les paramètres du site et contactez la personne responsable de votre site.', action: 'Ouvrir les paramètres du site' },
  en: { subject: 'AI app connected to {site}', lead: '{app} ({host}) can now {access} of {site} on your behalf.', read: 'read the content', write: 'read and change the content',
    note: 'If this was not you, disconnect it in Site settings and contact the person responsible for your site.', action: 'Open site settings' },
  es: { subject: 'Aplicación de IA conectada a {site}', lead: '{app} ({host}) ahora puede {access} de {site} en tu nombre.', read: 'leer el contenido', write: 'leer y cambiar el contenido',
    note: 'Si no fuiste tú, desconéctala en Configuración del sitio y contacta a la persona responsable de tu sitio.', action: 'Abrir configuración del sitio' }
};

/** Tells the person's address that an AI app was connected to one of their Sites, once per Connection. */
export function connectionNoticeEmail(details: { site: string; slug: string; app: string; host: string; write: boolean }, language: EmailLanguage): Email {
  const words = connectionWords[language], url = `https://login.yesid.dev/${encodeURIComponent(details.slug)}/settings?lang=${language}`;
  const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');
  const values = { app: details.app, host: details.host, site: details.site, access: details.write ? words.write : words.read };
  const lead = fill(words.lead, values), subject = fill(words.subject, { site: details.site });
  const html = fill(words.lead, Object.fromEntries(Object.entries(values).map(([key, value]) => [key, escapeHtml(value)])));
  return { subject, text: `${lead}\n${words.note}\n${url}\n`, html: emailShell(subject, `<p>${html}</p><p>${words.note}</p><a href="${url}">${words.action}</a>`, language, 'adaptive') };
}

export function ownerNoticeEmail(email: string, label: string, slug: string): Email {
  // Owner notices stay French until a recipient language preference exists.
  const url = `https://login.yesid.dev/${encodeURIComponent(slug)}/people`;
  // A sign-in confirms the address for every invitation it has, so this says what it proves, not that they visited this site.
  const note = `${email} a confirmé son adresse et peut maintenant modifier ${label}. Si vous ne reconnaissez pas cette adresse, retirez son accès sur la page Personnes.`;
  return { subject: 'Nouvelle personne sur votre site', text: `${note}\n${url}`, html: emailShell('Nouvelle personne', `<p>${escapeHtml(note)}</p><a href="${url}">Gérer les personnes</a>`, 'fr', 'adaptive') };
}

function emailShell(title: string, body: string, language: EmailLanguage, mode: EmailTheme | 'adaptive'): string {
  const c = colours(mode === 'adaptive' ? 'light' : mode);
  const headTheme = mode === 'adaptive'
    ? `<meta name="color-scheme" content="light dark"><style>@media(prefers-color-scheme:dark){.mail-ground{background-color:${darkPalette.background}!important}.mail-copy{color:${darkPalette.foreground}!important}.mail-accent,a{color:${darkPalette.accent}!important}}</style>`
    : `<meta name="color-scheme" content="${mode}"><meta name="supported-color-schemes" content="${mode}">`;
  const content = body.replaceAll('<p>', `<p class="mail-copy" style="font-size:16px;line-height:1.6;color:${c.foreground};">`).replaceAll('<a ', `<a class="mail-accent" style="color:${c.accent};" `);
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${headTheme}<title>${escapeHtml(title)}</title></head>
<body class="mail-ground" style="margin:0;padding:0;background-color:${c.background};">
<table class="mail-ground" role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${c.background}" style="background-color:${c.background};">
<tr><td height="8" bgcolor="${hazard.yellow}" style="background-image:repeating-linear-gradient(-45deg,${hazard.yellow} 0 12px,${hazard.black} 12px 24px);font-size:0;">&nbsp;</td></tr>
<tr><td align="center" style="padding:40px 24px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:420px;"><tr><td class="mail-copy" style="font-family:${SANS};color:${c.foreground};">
<p class="mail-accent" style="font-family:${MONO};font-size:13px;color:${c.accent};">yesid. | login</p>
<h1 class="mail-copy" style="font-size:28px;line-height:1.2;color:${c.foreground};">${escapeHtml(title)}</h1>${content}
<p class="mail-copy" style="padding-top:32px;font-family:${MONO};font-size:13px;color:${c.muted};">login.yesid.dev</p>
</td></tr></table></td></tr></table></body></html>`;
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
