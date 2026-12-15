import type { Locale } from './copy.ts';

/** The header and actions the Worker checks; tests/turnstile-client.test.ts holds them to the server's names. */
export const TURNSTILE_HEADER = 'X-Turnstile-Token';
export const TURNSTILE_ACTIONS = { emailCode: 'sign-in-email', password: 'sign-in-password', smsCode: 'sign-in-sms' } as const;
export type TurnstileAction = (typeof TURNSTILE_ACTIONS)[keyof typeof TURNSTILE_ACTIONS];

export const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const LOAD_TIMEOUT_MS = 10_000;
const CHALLENGE_TIMEOUT_MS = 15_000;

export type TurnstileTokenOutcome =
  | { ok: true; token: string }
  | { ok: false; reason: 'load' | 'failed' };

export interface TurnstilePort {
  /** Acquires a fresh single-use token bound to this sign-in action. */
  token(action: TurnstileAction): Promise<TurnstileTokenOutcome>;
  /** Resets the widget after each protected submit so tokens are never reused. */
  reset(): void;
}

export interface TurnstileWidgetApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  execute(containerOrId: string | HTMLElement): void;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

export interface BrowserTurnstileOptions {
  siteKey: string;
  locale: Locale;
  getHost: () => HTMLElement | null;
  getTheme: () => 'light' | 'dark';
  onInteractive?: (visible: boolean) => void;
  loadApi?: (forceReload: boolean) => Promise<TurnstileWidgetApi>;
  challengeTimeoutMs?: number;
}

let scriptLoad: Promise<TurnstileWidgetApi> | undefined;

/** The Turnstile API only if it has the methods used here: an element with `id="turnstile"` is not it. */
function windowTurnstile(): TurnstileWidgetApi | undefined {
  const candidate = typeof window !== 'undefined' ? (window as unknown as { turnstile?: Partial<TurnstileWidgetApi> }).turnstile : undefined;
  return candidate && (['render', 'execute', 'reset', 'remove'] as const).every(name => typeof candidate[name] === 'function')
    ? candidate as TurnstileWidgetApi
    : undefined;
}

/**
 * Loads Cloudflare Turnstile lazily with explicit rendering; retries cleanly after a failed load. The API is usable as
 * soon as the script's load event fires. `turnstile.ready()` is only for a script written into the page synchronously:
 * called after a dynamic load it warns and throws, which made every token request fail.
 */
export function loadTurnstileScript(forceReload = false, timeoutMs = LOAD_TIMEOUT_MS): Promise<TurnstileWidgetApi> {
  const existing = windowTurnstile();
  if (existing) return Promise.resolve(existing);
  if (scriptLoad && !forceReload) return scriptLoad;
  if (typeof document === 'undefined') return Promise.reject(new Error('Turnstile unavailable'));
  const promise = new Promise<TurnstileWidgetApi>((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT_SRC}"]`);
    if (script && forceReload) { script.remove(); script = null; }
    let settled = false;
    const fail = (el: HTMLScriptElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (scriptLoad === promise) scriptLoad = undefined;
      el?.remove();
      reject(new Error('Turnstile unavailable'));
    };
    const timer = setTimeout(() => fail(script), timeoutMs);
    if (!script) {
      script = document.createElement('script');
      script.src = TURNSTILE_SCRIPT_SRC;
      script.async = true;
      document.head.appendChild(script);
    }
    const target = script;
    target.addEventListener('load', () => {
      const loaded = windowTurnstile();
      if (!loaded) { fail(target); return; }
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Later callers find window.turnstile itself, so nothing stays cached here.
      if (scriptLoad === promise) scriptLoad = undefined;
      resolve(loaded);
    }, { once: true });
    target.addEventListener('error', () => fail(target), { once: true });
  });
  scriptLoad = promise;
  return promise;
}

/**
 * Manages one interaction-only Turnstile widget on the sign-in page.
 * Renders with `execution: 'execute'` so page load stays calm with zero layout shift,
 * and reveals the widget only if Cloudflare asks for an interaction.
 */
export function createBrowserTurnstile(options: BrowserTurnstileOptions): TurnstilePort & { preload(): void; dispose(): void } {
  const loadApi = options.loadApi ?? loadTurnstileScript;
  const challengeTimeoutMs = options.challengeTimeoutMs ?? CHALLENGE_TIMEOUT_MS;
  let api: TurnstileWidgetApi | undefined;
  let widgetId: string | null = null;
  let renderedHost: HTMLElement | null = null;
  let renderedAction: TurnstileAction | null = null;
  let renderedTheme: 'light' | 'dark' | null = null;
  let used = false;
  let loadFailed = false;
  let pending: { resolve: (outcome: TurnstileTokenOutcome) => void; timer?: ReturnType<typeof setTimeout> } | null = null;

  function settle(outcome: TurnstileTokenOutcome) {
    if (!pending) return;
    const current = pending;
    pending = null;
    if (current.timer !== undefined) clearTimeout(current.timer);
    options.onInteractive?.(false);
    current.resolve(outcome);
  }

  function reset() {
    options.onInteractive?.(false);
    if (widgetId && api) {
      try { api.reset(widgetId); } catch { /* Widget container may have been unmounted. */ }
    }
    used = false;
  }

  function removeWidget() {
    if (widgetId && api) {
      try { api.remove(widgetId); } catch { /* Widget container may have been unmounted. */ }
    }
    widgetId = null;
    renderedHost = null;
    renderedAction = null;
    renderedTheme = null;
    used = false;
  }

  function preload() {
    if (api) return;
    void loadApi(false).then(loaded => {
      api = loaded;
      loadFailed = false;
    }, () => {
      loadFailed = true;
    });
  }

  async function token(action: TurnstileAction): Promise<TurnstileTokenOutcome> {
    settle({ ok: false, reason: 'failed' });
    let turnstileApi = api;
    if (!turnstileApi) {
      try {
        turnstileApi = await loadApi(loadFailed);
        api = turnstileApi;
        loadFailed = false;
      } catch {
        loadFailed = true;
        return { ok: false, reason: 'load' };
      }
    }
    const host = options.getHost();
    if (!host) return { ok: false, reason: 'failed' };
    const theme = options.getTheme();

    return new Promise<TurnstileTokenOutcome>(resolve => {
      const entry: NonNullable<typeof pending> = { resolve };
      pending = entry;
      entry.timer = setTimeout(() => {
        reset();
        settle({ ok: false, reason: 'failed' });
      }, challengeTimeoutMs);

      try {
        if (widgetId && renderedHost === host && renderedAction === action && renderedTheme === theme) {
          if (used) turnstileApi.reset(widgetId);
          used = true;
          turnstileApi.execute(widgetId);
          return;
        }
        removeWidget();
        widgetId = turnstileApi.render(host, {
          sitekey: options.siteKey,
          action,
          language: options.locale,
          theme,
          appearance: 'interaction-only',
          execution: 'execute',
          callback: (value: unknown) => {
            settle(typeof value === 'string' && value.trim() ? { ok: true, token: value.trim() } : { ok: false, reason: 'failed' });
          },
          'error-callback': () => settle({ ok: false, reason: 'failed' }),
          'expired-callback': () => settle({ ok: false, reason: 'failed' }),
          'timeout-callback': () => settle({ ok: false, reason: 'failed' }),
          'before-interactive-callback': () => {
            if (pending?.timer !== undefined) { clearTimeout(pending.timer); pending.timer = undefined; }
            options.onInteractive?.(true);
          },
          'after-interactive-callback': () => options.onInteractive?.(false)
        });
        renderedHost = host;
        renderedAction = action;
        renderedTheme = theme;
        used = true;
        turnstileApi.execute(widgetId);
      } catch {
        removeWidget();
        settle({ ok: false, reason: 'failed' });
      }
    });
  }

  function dispose() {
    settle({ ok: false, reason: 'failed' });
    removeWidget();
  }

  return { preload, token, reset, dispose };
}
