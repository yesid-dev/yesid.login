import type { Browser, Locator, Page } from 'playwright-core';
import { copy, type Locale } from '../login/copy.ts';

export type Check = (name: string, passed: boolean, detail?: string) => void;
/** The design system animates page changes, and Chromium reports a harmless error when the next page does not take part. */
export const cancelledTransition = (error: Error): boolean =>
  /^Transition was (?:skipped|aborted because of invalid state\. ViewTransition opt-in disabled)$/.test(error.message);
const LOCALE_NAMES: Record<Locale, string> = { fr: 'Français', en: 'English', es: 'Español' };
const NEXT_LOCALE: Record<Locale, Locale> = { fr: 'es', en: 'fr', es: 'en' };
type OutlineResult = { style: string; width: number; offset: number; color: string; background: number[]; reliable: boolean; ratio: number; fill: string };
type ContrastReport = { outline?: OutlineResult; failures: string[] };

/** Shared alpha-composited WCAG relative-luminance contrast check run in the browser. */
function evaluateContrast(target: Element, mode: 'outline' | 'links' | 'page'): ContrastReport {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; const ctx = canvas.getContext('2d')!;
  const rgba = (value: string): [number, number, number, number] => {
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255];
  };
  const over = (t: [number, number, number, number], b: [number, number, number]): [number, number, number] =>
    [t[0] * t[3] + b[0] * (1 - t[3]), t[1] * t[3] + b[1] * (1 - t[3]), t[2] * t[3] + b[2] * (1 - t[3])];
  const luminance = (rgb: [number, number, number]) => rgb
    .map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const sample = (el: Element, prop: 'color' | 'outlineColor', includeSelf: boolean) => {
    // Composite each layer over the opaque canvas. Gradient/image backgrounds cannot be measured this way.
    const layers: [number, number, number, number][] = []; let reliable = true;
    for (let cur: Element | null = includeSelf ? el : el.parentElement; cur; cur = cur.parentElement) {
      const s = getComputedStyle(cur); if (s.backgroundImage !== 'none') reliable = false; layers.push(rgba(s.backgroundColor));
    }
    let bg: [number, number, number] = [255, 255, 255]; for (const layer of layers.reverse()) bg = over(layer, bg);
    const fgRaw = rgba(getComputedStyle(el)[prop]), a = luminance(over(fgRaw, bg)), b = luminance(bg);
    return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), fgRaw, bg, reliable };
  };
  if (mode === 'outline') {
    const s = getComputedStyle(target), m = sample(target, 'outlineColor', false);
    return { outline: { style: s.outlineStyle, width: parseFloat(s.outlineWidth), offset: parseFloat(s.outlineOffset), color: s.outlineColor, background: m.bg, reliable: m.reliable, ratio: m.ratio, fill: s.backgroundColor }, failures: [] };
  }
  if (mode === 'links') {
    return { failures: [...target.querySelectorAll('main a:not([class]), .legal-toc a, [data-heading-anchor]')].flatMap(node => {
      if (!node.getBoundingClientRect().width) return [];
      const style = getComputedStyle(node), m = sample(node, 'color', true);
      const probe = document.createElement('span'); probe.style.color = 'var(--primary)'; node.appendChild(probe);
      const orange = rgba(getComputedStyle(probe).color); probe.remove();
      return [0, 1, 2].some(i => m.fgRaw[i] !== orange[i]) || m.ratio < 4.5 ? [`${node.textContent}: ${style.color}, ${m.ratio.toFixed(2)}`] : [];
    }) };
  }
  return { failures: [...target.querySelectorAll('main p,main label,main a,main strong,main span,main button,main input,body>p,body>h1,body>a,td:not(:has(table))')].flatMap(node => {
    const r = node.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || (!node.textContent?.trim() && node.tagName !== 'INPUT')) return [];
    const m = sample(node, 'color', true); return m.ratio >= 4.5 ? [] : [`${node.tagName}: ${m.ratio.toFixed(2)}`];
  }) };
}

export async function log10Chrome(page: Page, lang: Locale, check: Check) {
  const footer = page.getByTestId('footer'), text = await footer.textContent() ?? '', strings = copy[lang];
  check(`LOG-10 footer has no availability labels ${lang}`, !/\b(Live|En direct|En vivo|SYSTEM|SYSTÈME|SISTEMA)\b/i.test(text));
  check(`LOG-10 footer has no status lamp ${lang}`, await footer.locator('[data-slot="status-dot"]').count() === 0);
  check(`LOG-10 footer has no date or time ${lang}`, !/\d/.test(text) && await footer.locator('time').count() === 0);
  check(`LOG-10 tagline keeps its words without slashes ${lang}`, await footer.getByText(strings.footerTagline, { exact: true }).isVisible() && !text.includes('//'));
  check(`LOG-10 theme name unchanged ${lang}`, await page.getByRole('switch', { name: strings.theme, exact: true }).isVisible());
  // The language link is named by its destination: the next language's own name, marked with its lang, then the boards.
  // French puts a no-break space before the colon; the text check keeps that space exact.
  const next = NEXT_LOCALE[lang], spoken = `${strings.language}${lang === 'fr' ? '\u00a0: ' : ': '}${LOCALE_NAMES[next]} (EN FR ES)`;
  const language = page.getByRole('link', { name: spoken, exact: true });
  check(`LOG-10 language link named by its destination ${lang}`, await language.isVisible() && (await language.textContent())!.includes(spoken));
  check(`LOG-10 language link marks its destination language ${lang}`, await language.getAttribute('hreflang') === next && await language.locator(`[lang="${next}"]`).textContent() === LOCALE_NAMES[next]);
  check(`LOG-10 language link has no live region ${lang}`, await language.locator('[aria-live]').count() === 0);
  check(`LOG-10 no header menu ${lang}`, await page.getByRole('button', { name: 'Menu', exact: true }).count() === 0);
}

/** Reach the action using Tab only, then measure the real :focus-visible outline. S-1/S-5 remain unchanged. */
export async function log10Focus(page: Page, action: Locator, name: string, check: Check) {
  for (let tabs = 0; tabs < 50; tabs++) { await page.keyboard.press('Tab'); if (await action.evaluate(el => el === document.activeElement)) break; }
  check(`LOG-10 keyboard reaches ${name}`, await action.evaluate(el => el === document.activeElement && el.matches(':focus-visible')));
  // Flush the focus transition before collecting its animations.
  await action.evaluate(async el => { void getComputedStyle(el).outlineColor; await Promise.all(el.getAnimations().map(a => a.finished)); });
  const ring = (await action.evaluate(evaluateContrast, 'outline' as const)).outline!;
  check(`LOG-10 filled action ${name}`, !/rgba\(0, 0, 0, 0\)|transparent/.test(ring.fill), ring.fill);
  check(`LOG-10 visible outline ${name}`, ring.style !== 'none' && ring.style !== 'hidden' && ring.width >= 2, JSON.stringify(ring));
  // Fail closed: an unmeasurable ring (background image behind it, or an inset outline) must be looked at, never skipped.
  check(`LOG-10 outline contrast measurable ${name}`, ring.reliable && ring.offset >= 0, JSON.stringify(ring));
  check(`LOG-10 outline contrast at least 3:1 ${name}`, ring.ratio >= 3, JSON.stringify(ring));
  console.info(`LOG-10 outline ${name}: ${JSON.stringify(ring)}`);
}

export async function log10Preferences(browser: Browser, origin: string, check: Check) {
  // Unsupported browser language makes the unchanged French fallback deterministic.
  const context = await browser.newContext({ locale: 'de-DE' }), page = await context.newPage();
  try {
    await page.goto(origin); await page.locator('#email').waitFor();
    check('LOG-10 default without query or preference is French', await page.locator('html').getAttribute('lang') === 'fr');
    await page.evaluate(() => localStorage.setItem('login.language', 'unsupported'));
    await page.goto(`${origin}/?lang=unsupported`); await page.locator('#email').waitFor();
    check('LOG-10 invalid query and stored preference fall back to French', await page.locator('html').getAttribute('lang') === 'fr');
    await page.goto(`${origin}/?lang=en`); await page.locator('#email').waitFor();
    for (const next of ['fr', 'es', 'en']) {
      const link = page.getByTestId('language-toggle');
      check(`LOG-10 language link targets ${next}`, new URL((await link.getAttribute('href'))!, origin).searchParams.get('lang') === next);
      await link.click(); await page.waitForURL(`**/?lang=${next}`); await page.locator('#email').waitFor();
      check(`LOG-10 language link opens ${next}`, await page.locator('html').getAttribute('lang') === next);
    }
  } finally { await context.close(); }
  for (const touch of [true, false]) {
    const context = await browser.newContext({ hasTouch: touch, isMobile: touch, viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage(); await page.goto(origin); await page.locator('#email').waitFor();
      const result = await page.evaluate(() => ({
        coarse: matchMedia('(pointer: coarse)').matches, fine: matchMedia('(pointer: fine)').matches,
        values: [document.documentElement, document.body].map(el => ({ x: getComputedStyle(el).overscrollBehaviorX, y: getComputedStyle(el).overscrollBehaviorY }))
      }));
      check(`LOG-10 ${touch ? 'touch/coarse' : 'fine'} context`, touch ? result.coarse && !result.fine : result.fine && !result.coarse, JSON.stringify(result));
      if (touch) check('LOG-10 native touch overscroll on root and body', result.values.every(v => v.x === 'auto' && v.y === 'auto'), JSON.stringify(result));
      console.info(`LOG-10 overscroll ${touch ? 'touch' : 'fine'}: ${JSON.stringify(result)}`);
    } finally { await context.close(); }
  }
}

/** Every login state is checked, including ErrorIllustration, which is still by default since yesid.design v0.42.0 (Y-30). */
function motionSnapshot() {
  const cms = !!document.querySelector('script[src="/editor/sveltia-cms.js"]') && !document.querySelector('#editor-start');
  return { cms, motionAllowed: !matchMedia('(prefers-reduced-motion: reduce)').matches,
    infinite: document.getAnimations().filter(a => a.effect?.getTiming().iterations === Infinity).map(a => {
      const target = (a.effect as KeyframeEffect | null)?.target;
      return { animation: 'animationName' in a ? a.animationName : a.id, state: a.playState,
        target: target instanceof Element ? { tag: target.tagName, id: target.id, classes: [...target.classList] } : null };
    }) };
}

export async function log10Motion(page: Page, name: string, check: Check) {
  // Finite entrances/transitions may finish; never wait for or hide an infinite animation.
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))); });
  const result = await page.evaluate(motionSnapshot);
  check(`LOG-10 motion allowed ${name}`, result.motionAllowed);
  if (result.cms) { console.info(`LOG-10 Sveltia replaced login loading: ${name}`); return; }
  check(`LOG-10 no infinite animation ${name}`, result.infinite.length === 0, JSON.stringify(result.infinite));
}

/** Observe settled states in every context, preserving explicit reducedMotion: 'reduce' contexts. */
export function watchMotion(browser: Browser, check: Check) {
  const failures = new Set<string>(); let samples = 0, motionAllowedSamples = 0;
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async options => {
    const reduced = options?.reducedMotion === 'reduce';
    const context = await newContext(options?.reducedMotion === undefined ? { ...options, reducedMotion: 'no-preference' } : options);
    await context.exposeBinding('__log10MotionReport', ({ page }, result: ReturnType<typeof motionSnapshot>) => {
      if (result.cms) return; samples++;
      if (!reduced && result.motionAllowed) motionAllowedSamples++;
      if ((!reduced && !result.motionAllowed) || result.infinite.length) failures.add(JSON.stringify({ path: new URL(page.url()).pathname, ...result }));
    });
    await context.addInitScript(`globalThis.__log10InspectMotion = (${motionSnapshot.toString()});`);
    await context.addInitScript(() => {
      if (location.protocol !== 'http:') return;
      let changed = performance.now();
      new MutationObserver(() => { changed = performance.now(); }).observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
      setInterval(() => {
        if (document.readyState === 'loading' || performance.now() - changed < 150) return;
        const inspect = Reflect.get(globalThis, '__log10InspectMotion') as () => ReturnType<typeof motionSnapshot>;
        const report = Reflect.get(globalThis, '__log10MotionReport') as (value: ReturnType<typeof motionSnapshot>) => Promise<void>;
        void report(inspect()).catch(() => {}); // Closing a context can discard its last sample.
      }, 250);
    });
    return context;
  };
  return () => {
    check('LOG-10 settled login states were observed with motion allowed', motionAllowedSamples > 0, String(motionAllowedSamples));
    check(`LOG-10 no infinite animation across ${samples} settled login-state samples`, failures.size === 0, [...failures].join('; '));
  };
}

/** LOG-11 changes presentation only; S-1/S-5, S-17 and A-1 proofs remain unchanged. */
export async function log11Chrome(page: Page, name: string, check: Check) {
  const pill = page.getByTestId('nav-pill');
  check(`LOG-11 no menu control ${name}`, await page.getByTestId('nav-menu-toggle').count() === 0 && await page.getByRole('button', { name: 'Menu', exact: true }).count() === 0);
  check(`LOG-11 house and product brand ${name}`, await pill.getByRole('link', { name: /^yesid/ }).isVisible() && await pill.getByRole('link', { name: 'Login', exact: true }).isVisible(), await pill.ariaSnapshot());
  const geometry = await pill.evaluate(el => {
    const box = el.getBoundingClientRect(), divider = el.querySelector('[data-slot="product-brand"] > [aria-hidden="true"]')!;
    const d = divider.getBoundingClientRect(), before = divider.previousElementSibling!.getBoundingClientRect(), after = divider.nextElementSibling!.getBoundingClientRect();
    const split = parseFloat(getComputedStyle(el).getPropertyValue('--nav-split-space'));
    const controls = [...el.querySelectorAll('[data-slot="theme-toggle"], [data-slot="language-toggle"]')];
    return {
      split, splitGaps: [d.left - before.right, after.left - d.right], fits: box.left >= 0 && box.right <= innerWidth,
      divider: d.width > 0 && d.height > 0 && getComputedStyle(divider).backgroundColor !== 'rgba(0, 0, 0, 0)',
      controls: controls.length === 2 && controls.every(c => { const r = c.getBoundingClientRect(); return r.width >= 44 && r.height >= 44 && r.left >= box.left && r.right <= box.right; }),
      unlabeled: [...el.querySelectorAll('.fallback-control-label')].every(l => getComputedStyle(l).display === 'none')
    };
  });
  check(`LOG-11 divider and navbar controls fit ${name}`, geometry.fits && geometry.divider && geometry.controls && geometry.unlabeled, JSON.stringify(geometry));
  check(`LOG-14 navbar divider uses shared equal spacing ${name}`, geometry.splitGaps.every(gap => Math.abs(gap - geometry.split) < 0.6), JSON.stringify(geometry));
  // The link is spoken by the language it opens, in that language's own name.
  const next = NEXT_LOCALE[await page.locator('html').getAttribute('lang') as Locale];
  check(`LOG-11 language spoken by name ${name}`, await page.getByTestId('language-toggle').and(page.getByRole('link', { name: LOCALE_NAMES[next] })).count() === 1);
  const moving = await pill.locator('[data-slot="wordmark"]').evaluateAll(nodes =>
    nodes.flatMap(node => [node, ...node.querySelectorAll('*')]).some(node => node.getAnimations().some(a => a.playState === 'running')));
  check(`LOG-11 wordmark still with motion allowed ${name}`, !moving && await page.evaluate(() => matchMedia('(prefers-reduced-motion: no-preference)').matches));
}

export async function log11Error(page: Page, name: string, check: Check) {
  const error = page.locator('[data-slot="error-page"]');
  if (!await error.count()) return;
  const heading = await error.getByRole('heading', { level: 1 }).innerText();
  check(`LOG-11 error navigation named by heading ${name}`, await error.getByRole('navigation', { name: heading, exact: true }).count() === 1);
  check(`LOG-11 error starts quietly ${name}`, await error.getByTestId('hazard-tape').count() === 0 && await error.getByTestId('error-label').count() === 0);
  check(`LOG-11 recovery precedes illustration ${name}`, await error.evaluate(el =>
    !!(el.querySelector('nav')!.compareDocumentPosition(el.querySelector('.error-illustration')!) & Node.DOCUMENT_POSITION_FOLLOWING)));
}

export async function log11Links(page: Page, name: string, check: Check) {
  const { failures } = await page.locator('html').evaluate(evaluateContrast, 'links' as const);
  check(`LOG-11 text links orange and contrast >=4.5 ${name}`, failures.length === 0, failures.join('; '));
}
export async function checkContrast(page: Page, name: string, check: Check) {
  const { failures } = await page.locator('html').evaluate(evaluateContrast, 'page' as const);
  check('text contrast at least 4.5:1: ' + name, failures.length === 0, failures.join(', '));
}

/** Isolate the release contract from the real-code journeys; no email or privileged write is sent. */
export async function log11Acceptance(browser: Browser, origin: string, check: Check) {
  const audit = async (page: Page, tag: string, withError = true) => { await log11Chrome(page, tag, check); if (withError) await log11Error(page, tag, check); await log11Links(page, tag, check); };
  for (const lang of ['en', 'fr', 'es']) for (const theme of ['light', 'dark'] as const) for (const width of [320, 390, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: theme, reducedMotion: 'no-preference' });
    try {
      const page = await context.newPage(), name = `${lang}/${theme}/${width}`;
      for (const path of ['/', '/legal/privacy', '/legal/terms', '/missing/']) {
        await page.goto(`${origin}${path}?lang=${lang}`, { waitUntil: 'domcontentloaded' }); await page.getByTestId('footer').waitFor(); await audit(page, name + path);
      }
      await page.evaluate(() => localStorage.setItem('login.session.example', JSON.stringify({ token: 'release-test' })));
      await page.route('**/auth/api/get-session', route => route.fulfill({ json: { session: {}, user: { id: 'release-user', email: 'current@example.test' } } }));
      await page.route('**/auth/sites', route => route.fulfill({ json: [{ slug: 'example' }] }));
      await page.route('**/account', route => route.request().headers().authorization ? route.fulfill({ json: {} }) : route.continue());
      await page.route('**/example/settings', route => route.request().headers().authorization ? route.fulfill({ json: {} }) : route.continue());
      await page.route('**/auth/security', route => route.fulfill({ json: { email: 'current@example.test', confirmedFor: 0, passkeys: [] } }));
      await page.route('**/auth/connections', route => route.fulfill({ json: [] }));
      for (const status of [200, 403, 502]) {
        await page.route('**/example/people/members', route => route.fulfill({ status, json: status === 200 ? [] : {} }));
        await page.goto(`${origin}/example/people?lang=${lang}`, { waitUntil: 'domcontentloaded' });
        await page.locator(status === 200 ? '#email:enabled' : '[data-slot="error-page"]').waitFor();
        await audit(page, name + status); await page.unroute('**/example/people/members');
      }
      await page.goto(`${origin}/account?site=example&lang=${lang}`, { waitUntil: 'domcontentloaded' }); await page.locator('#email:enabled').waitFor();
      await audit(page, name + '/account', false);
      await page.goto(`${origin}/example/settings?lang=${lang}`, { waitUntil: 'domcontentloaded' }); await page.locator('#connections-heading').waitFor();
      await audit(page, name + '/example/settings', false);
    } finally { await context.close(); }
  }
}
