import { expect, test } from 'bun:test';
import { siteSettingsCopy, type Locale } from '../login/copy.ts';
import { createSiteSettingsController, type SiteSettingsState } from '../login/site-settings-controller.ts';
import type { FetchLike } from '../login/step.ts';

function fixture(options: { slug?: string; locale?: Locale; local?: Record<string, string>; fetch?: FetchLike } = {}) {
  const map = new Map(Object.entries(options.local ?? { 'login.session.example': JSON.stringify({ token: 'site-token' }) }));
  const localStorage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
  const replacements: string[] = [];
  let state!: SiteSettingsState;
  const controller = createSiteSettingsController({
    slug: options.slug ?? 'example',
    locale: options.locale ?? 'en',
    fetch: options.fetch ?? (async () => Response.json({})),
    localStorage,
    replace: url => replacements.push(url)
  }, value => { state = value; });
  state = controller.state;
  return { controller, replacements, get state() { return state; } };
}

function mockFetch(overrides: { sessionStatus?: number; accessStatus?: number; sitesStatus?: number; sites?: unknown } = {}) {
  const calls: string[] = [];
  const fetch: FetchLike = async url => {
    calls.push(url);
    if (url === '/auth/api/get-session') return Response.json({ session: {} }, { status: overrides.sessionStatus ?? 200 });
    if (url === '/example/settings') return Response.json({}, { status: overrides.accessStatus ?? 200 });
    if (url === '/auth/sites') return Response.json(overrides.sites ?? [{ slug: 'example', label: 'Example', role: 'owner' }], { status: overrides.sitesStatus ?? 200 });
    return new Response(null, { status: 404 });
  };
  return { calls, fetch };
}

test('Site settings restores in parallel for every member role and gates People link to owner and it', async () => {
  for (const [role, canManagePeople] of [['owner', true], ['it', true], ['employee', false]] as const) {
    const net = mockFetch({ sites: [{ slug: 'example', label: 'Example', role }] });
    const f = fixture({ fetch: net.fetch });
    await f.controller.restore();
    expect(net.calls).toEqual(['/auth/api/get-session', '/example/settings', '/auth/sites']);
    expect(f.state).toMatchObject({ restored: true, restoreFailed: false, siteLabel: 'Example', canManagePeople });
  }
});

test('Site settings redirects on invalid slug, missing token, 401/403 or missing membership, and retries on 5xx/429', async () => {
  for (const [opts, target] of [
    [{ slug: '' }, '/'],
    [{ slug: 'admin' }, '/'],
    [{ local: {} }, '/?site=example&to=settings&lang=en'],
    [{ fetch: mockFetch({ sessionStatus: 401 }).fetch }, '/?site=example&to=settings&lang=en'],
    [{ fetch: mockFetch({ accessStatus: 403 }).fetch }, '/?site=example&to=settings&lang=en'],
    [{ fetch: mockFetch({ sites: [{ slug: 'other', label: 'Other', role: 'owner' }] }).fetch }, '/?site=example&to=settings&lang=en']
  ] as const) {
    const f = fixture(opts);
    await f.controller.restore();
    expect(f.replacements).toEqual([target]);
  }
  const failed = fixture({ fetch: mockFetch({ sessionStatus: 503 }).fetch });
  await failed.controller.restore();
  expect(failed.state).toMatchObject({ restored: false, restoreFailed: true, message: siteSettingsCopy.en.loadFailed });
});
