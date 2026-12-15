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
  // A second caller while the script is still loading shares the same load and script.
  const second = loadTurnstileScript();
  expect(page.scripts).toHaveLength(1);
  expect(page.scripts[0]!.src).toBe(TURNSTILE_SCRIPT_SRC);
  page.window.turnstile = liveLikeApi();
  page.scripts[0]!.dispatchEvent(new Event('load'));
  expect(await loading).toBe(page.window.turnstile);
  expect(await second).toBe(page.window.turnstile!);
  // The script stays in the page, and a later caller gets the same API without another script.
  expect(page.scripts).toHaveLength(1);
  expect(await loadTurnstileScript()).toBe(page.window.turnstile!);
});

test('a script that loads without the API, fails or times out is removed, and a plain retry starts clean', async () => {
  const page = fakePage();
  const empty = loadTurnstileScript(true);
  page.scripts[0]!.dispatchEvent(new Event('load'));
  await expect(empty).rejects.toThrow('Turnstile unavailable');
  expect(page.scripts).toHaveLength(0);

  // Not forced: a failed load must not stay cached.
  const blocked = loadTurnstileScript();
  expect(page.scripts).toHaveLength(1);
  page.scripts[0]!.dispatchEvent(new Event('error'));
  await expect(blocked).rejects.toThrow('Turnstile unavailable');
  expect(page.scripts).toHaveLength(0);

  const slow = loadTurnstileScript(false, 5);
  expect(page.scripts).toHaveLength(1);
  await expect(slow).rejects.toThrow('Turnstile unavailable');
  expect(page.scripts).toHaveLength(0);

  // Something named turnstile that is not the API (an element with that id) does not count as loaded.
  const named = loadTurnstileScript();
  page.window.turnstile = {} as TurnstileWidgetApi;
  page.scripts[0]!.dispatchEvent(new Event('load'));
  await expect(named).rejects.toThrow('Turnstile unavailable');
});

test('without a page there is nothing to load and nothing is cached', async () => {
  await expect(loadTurnstileScript()).rejects.toThrow('Turnstile unavailable');
  const page = fakePage();
  const loading = loadTurnstileScript();
  expect(page.scripts).toHaveLength(1);
  page.window.turnstile = liveLikeApi();
  page.scripts[0]!.dispatchEvent(new Event('load'));
  expect(await loading).toBe(page.window.turnstile);
});
