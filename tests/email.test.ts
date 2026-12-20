import assert from 'node:assert/strict';
import { test, expect } from 'bun:test';
import tokens from '@yesid/tokens/tokens.json';
import { passcodeEmail, emailLanguage, welcomeEmail, emailChangedEmail, ownerNoticeEmail, connectionNoticeEmail } from '../src/mail/index.ts';

const email = passcodeEmail('482915');

for (const language of ['fr', 'en', 'es'] as const) {
  test(`S-4: ${language} plain text code is a contiguous line without punctuation`, () => {
    const message = passcodeEmail('048213', language);
    expect(message.text.split('\n').filter(line => line.includes('048213'))).toEqual(['048213']);
    expect(message.html).toContain('>048213</p>');
    const instruction = { fr: 'Entrez ce code', en: 'Enter this code', es: 'Escribe este código' }[language];
    expect(message.text).toContain(instruction);
    expect(message.html).toContain(instruction);
  });

  test(`LOG-7: ${language} invitation names the site and explains first sign-in in both formats`, () => {
    const message = welcomeEmail('Example', 'example', language);
    expect(message.html.match(/<h1[^>]*>(.*?)<\/h1>/)?.[1]).toContain('Example');
    const instructions = {
      fr: ['cette adresse courriel', '6 chiffres', 'Aucun mot de passe', '7 jours'],
      en: ['this email address', '6-digit', 'No password', '7 days'],
      es: ['este correo', '6 dígitos', 'No necesitas contraseña', '7 días']
    }[language];
    for (const instruction of instructions) {
      expect(message.text).toContain(instruction);
      expect(message.html).toContain(instruction);
    }
    expect(message.html).toContain('href="https://login.yesid.dev/example/"');
    for (const paragraph of message.html.matchAll(/<p[^>]*>(.*?)<\/p>/g)) {
      if (paragraph[1].includes('yesid.') || paragraph[1] === 'login.yesid.dev') continue;
      expect(message.text).toContain(paragraph[1]);
    }
  });

  test(`LOG-7: ${language} account notice agrees across HTML and text`, () => {
    const message = emailChangedEmail(language);
    expect(message.html).toContain(`<html lang="${language}"`);
    expect(message.html).toContain(`<title>${message.subject}</title>`);
    expect(message.html).toContain(message.text.split('\n')[0]);
  });
}

test('LOG-7: Owner notices remain French and describe address confirmation', () => {
  const message = ownerNoticeEmail('person@example.test', 'Example', 'example');
  expect(message.subject).toBe('Nouvelle personne sur votre site');
  expect(message.html).toContain('<html lang="fr"');
  expect(message.text).toContain('a confirmé son adresse');
  expect(message.html).toContain(message.text.split('\n')[0]);
});

test('the code appears in the subject, the HTML and the plain text', () => {
  assert.match(email.subject, /482915/);
  assert.match(email.html, /482915/);
  assert.match(email.text, /482915/);
});

test('the plain text version says the same thing, with no markup', () => {
  assert.match(email.text, /5 minutes/);
  assert.match(email.text, /ignorez/i);
  assert.doesNotMatch(email.text, /</);
});

test('the colours come from the design tokens, not copied values', () => {
  const { dark, brand } = tokens.color as unknown as Record<string, Record<string, { $value?: string; value?: string }>>;
  const value = (token: { $value?: string; value?: string }) => (token.$value ?? token.value) as string;
  for (const colour of [value(dark.background), value(dark.foreground), value(dark.card), value(brand.accent)]) {
    assert.ok(email.html.toLowerCase().includes(colour.toLowerCase()), colour);
  }
});

test('the email loads nothing from outside, and needs no stylesheet', () => {
  assert.doesNotMatch(email.html, /<img|<link|<script|url\(|https?:\/\//i);
  assert.doesNotMatch(email.html, /<style/i);
});

test('it declares its language and dark colours for mail apps', () => {
  assert.match(email.html, /<html lang="fr"/);
  assert.match(email.html, /name="color-scheme" content="dark"/);
});

test('only a six-digit code can enter the email', () => {
  for (const code of ['', '12345', '1234567', '<b>12</b>', '12345a']) {
    assert.throws(() => passcodeEmail(code), /six digits/, code);
  }
});

test('all email languages retain expiry, code and image-free layout', () => {
  for (const language of ['fr', 'en', 'es'] as const) {
    const message = passcodeEmail('482915', language);
    assert.match(message.html, new RegExp(`<html lang="${language}"`));
    assert.match(message.text, /482915/);
    assert.match(message.text, /5 minut/);
    assert.doesNotMatch(message.html, /<img|<link|<script|url\(|https?:\/\//i);
  }
  for (const value of ['FR', 'es-CO', '<script>', '', null]) assert.equal(emailLanguage(value), 'fr');
});

test('each language punctuates its subject its own way', () => {
  assert.equal(passcodeEmail('123456', 'fr').subject, 'Votre code de connexion : 123456');
  assert.equal(passcodeEmail('123456', 'en').subject, 'Your sign-in code: 123456');
  assert.equal(passcodeEmail('123456', 'es').subject, 'Tu código de inicio de sesión: 123456');
});

test('Account codes name the email change, not the sign-in page, in every language', () => {
  const page = { fr: 'Changer mon courriel', en: 'Change my email', es: 'Cambiar mi correo' } as const;
  const signInPage = { fr: 'page de connexion', en: 'sign-in page', es: 'inicio de sesión' } as const;
  for (const language of ['fr', 'en', 'es'] as const) {
    const message = passcodeEmail('123456', language, 'dark', 'account');
    expect(message.subject.endsWith(' 123456')).toBe(true);
    expect(message.subject).not.toBe(passcodeEmail('123456', language).subject);
    expect(message.text).toContain(page[language]);
    expect(message.text).not.toContain(signInPage[language]);
    expect(message.text.split('\n').filter(line => line.includes('123456'))).toEqual(['123456']);
  }
});

test('security codes say they confirm it is you on Account, never sign in or change the email', () => {
  for (const language of ['fr', 'en', 'es'] as const) {
    const message = passcodeEmail('123456', language, 'light', 'security');
    expect(message.subject.endsWith(' 123456')).toBe(true);
    for (const other of ['sign-in', 'account'] as const) expect(message.subject).not.toBe(passcodeEmail('123456', language, 'light', other).subject);
    expect(message.text).toContain({ fr: 'page Compte', en: 'Account page', es: 'página Cuenta' }[language]);
    expect(message.html).toContain('color-scheme" content="light"');
  }
});

test('welcome escapes labels and contains only an editor link, no images or codes', async () => {
  for (const language of ['fr', 'en', 'es'] as const) {
    const email = welcomeEmail('<img src=x onerror="bad()">', 'a', language);
    expect(email.html).not.toContain('<img'); expect(email.html).toContain('&lt;img');
    expect(email.text).toContain('https://login.yesid.dev/a/');
  }
});

test('the welcome subject names the site in each language', () => {
  assert.equal(welcomeEmail('Example', 'example', 'fr').subject, 'Accès à l’éditeur de Example');
  assert.equal(welcomeEmail('Example', 'example', 'en').subject, 'Access to the editor for Example');
  assert.equal(welcomeEmail('Example', 'example', 'es').subject, 'Acceso al editor de Example');
});


test('theme is allowlisted and changes only colours in code email', async () => {
  const { emailTheme } = await import('../src/mail/index.ts');
  expect(emailTheme('light')).toBe('light'); expect(emailTheme('dark')).toBe('dark');
  for (const value of [null, 'LIGHT', '<style>']) expect(emailTheme(value)).toBe('dark');
  const light = passcodeEmail('123456','en','light'), dark = passcodeEmail('123456','en','dark');
  expect(light.subject).toBe(dark.subject); expect(light.text).toBe(dark.text);
  expect(light.html).toContain('content="light"'); expect(light.html).not.toBe(dark.html);
});
test('unsolicited notices follow reader theme and escape all supplied content', async () => {
  const { ownerNoticeEmail, emailChangedEmail } = await import('../src/mail/index.ts');
  for (const message of [welcomeEmail('<evil>','a','fr'),ownerNoticeEmail('<evil>','<site>','a'),emailChangedEmail('en')]) {
    expect(message.html).toContain('prefers-color-scheme:dark');
    expect(message.html).not.toContain('<evil>'); expect(message.html).not.toContain('<site>');
  }
});

test('a Connection notice names the Site, app, host and access in every language, with the app name escaped', () => {
  const details = { site: 'Site A', slug: 'site-a', app: '<b>Fake</b> & Co', host: 'app.example.test', write: false };
  for (const language of ['fr', 'en', 'es'] as const) {
    const notice = connectionNoticeEmail(details, language);
    expect(notice.subject).toContain('Site A');
    expect(notice.html).toContain('&lt;b&gt;Fake&lt;/b&gt; &amp; Co');
    expect(notice.html).not.toContain('<b>Fake');
    expect(notice.text).toContain('app.example.test');
    expect(notice.html).toContain('https://login.yesid.dev/site-a/settings');
    expect(notice.html).toContain('mail-card');
    expect(notice.html).toContain('mail-btn');
    expect(notice.html).toContain('mail-tile');
  }
  expect(connectionNoticeEmail({ ...details, write: true }, 'en').text).toContain('read and change the content');
  expect(connectionNoticeEmail(details, 'en').text).toContain('can now read the content of Site A');
});

test('all transactional emails use the card layout, preheader, zero external images and no em dashes', () => {
  const samples = [
    passcodeEmail('482915', 'fr', 'dark', 'sign-in'),
    passcodeEmail('482915', 'en', 'light', 'account'),
    passcodeEmail('482915', 'es', 'dark', 'security'),
    welcomeEmail('Example', 'example', 'fr'),
    emailChangedEmail('en'),
    ownerNoticeEmail('person@example.test', 'Example', 'example'),
    connectionNoticeEmail({ site: 'Example', slug: 'example', app: 'Claude', host: 'claude.ai', write: true }, 'es')
  ];
  for (const sample of samples) {
    expect(sample.html).toContain('mail-card');
    expect(sample.html).toContain('mso-hide:all');
    expect(sample.html).not.toContain('<img');
    expect(sample.text).not.toContain('\u2014');
    expect(sample.html).not.toContain('\u2014');
  }
});
