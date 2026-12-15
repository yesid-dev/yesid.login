import { afterEach, expect, test } from 'bun:test';
import { loadTurnstileScript, TURNSTILE_SCRIPT_SRC, type TurnstileWidgetApi } from '../login/turnstile.ts';

// A page stub just big enough for the loader: one <head>, script elements that fire load or error on demand.
type FakeScript = EventTarget & { src: string; async: boolean; removed: boolean; remove(): void };
function fakePage() {
  const scripts: FakeScript[] = [];
  const document = {
    head: { appendChild: (el: FakeScript) => { scripts.push(el); return el; } },
    createElement: () => Object.assign(new EventTarget(), { src: '', async: false, removed: false, remove(this: FakeScript) { this.removed = true; scripts.splice(scripts.indexOf(this), 1); } }),
    querySelector: (selector: string) => scripts.find(s => selector.includes(s.src)) ?? null
  };
  const window: { turnstile?: TurnstileWidgetApi } = {};
  Object.assign(globalThis, { document, window });
  return { scripts, window };
}

// Cloudflare's own ready() warns and throws when api.js was added dynamically, as the live page showed.
const liveLikeApi = () => ({
  ready: () => { throw new Error('[Cloudflare Turnstile] turnstile.ready() would break if called *before* the Turnstile api.js script is loaded by visitors.'); },
  render: () => 'widget', execute: () => {}, reset: () => {}, remove: () => {}
}) as TurnstileWidgetApi;

afterEach(() => { delete (globalThis as Record<string, unknown>).document; delete (globalThis as Record<string, unknown>).window; });

test('a dynamically loaded api.js is used as soon as it loads, without turnstile.ready()', async () => {
  const page = fakePage();
  const loading = loadTurnstileScript(true);
  expect(page.scripts).toHaveLength(1);
  expect(page.scripts[0]!.src).toBe(TURNSTILE_SCRIPT_SRC);
  page.window.turnstile = liveLikeApi();
  page.scripts[0]!.dispatchEvent(new Event('load'));
  expect(await loading).toBe(page.window.turnstile);
  // The script stays in the page, and a second caller gets the same API without another script.
  expect(page.scripts).toHaveLength(1);
  expect(await loadTurnstileScript()).toBe(page.window.turnstile!);
});

test('a script that loads without defining turnstile, or fails, is removed so a retry starts clean', async () => {
  const page = fakePage();
  const empty = loadTurnstileScript(true);
  page.scripts[0]!.dispatchEvent(new Event('load'));
  await expect(empty).rejects.toThrow('Turnstile unavailable');
  expect(page.scripts).toHaveLength(0);

  const blocked = loadTurnstileScript(true);
  page.scripts[0]!.dispatchEvent(new Event('error'));
  await expect(blocked).rejects.toThrow('Turnstile unavailable');
  expect(page.scripts).toHaveLength(0);
});
