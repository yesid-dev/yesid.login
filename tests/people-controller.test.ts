import { expect, test } from 'bun:test';
import { peopleCopy, type Locale } from '../login/copy.ts';
import { createPeopleController, type MemberRow, type PeopleState } from '../login/people-controller.ts';
import type { FetchLike } from '../login/step.ts';

function fixture(options: { locale?: Locale; token?: string | null; fetch?: FetchLike } = {}) {
  const map = new Map<string, string>();
  if (options.token !== null) map.set('login.session.example', JSON.stringify({ token: options.token ?? 'people-token' }));
  const replacements: string[] = []; let state!: PeopleState;
  const controller = createPeopleController({
    slug: 'example', locale: options.locale ?? 'en', fetch: options.fetch ?? (async () => Response.json([])),
    localStorage: { getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: key => { map.delete(key); } },
    replace: url => replacements.push(url)
  }, value => { state = value; });
  state = controller.state;
  return { controller, replacements, get state() { return state; } };
}

test('restore loads members in one RTT without /auth/sites and handles 401/403/502', async () => {
  const calls: string[] = [], members: MemberRow[] = [{ id: 'u1', email: 'owner@example.test', role: 'owner', status: 'active', lastEdit: null }];
  const f = fixture({ fetch: async url => { calls.push(url); return Response.json(members); } });
  await f.controller.restore();
  expect(calls).toEqual(['/example/people/members']);
  expect(f.state).toMatchObject({ allowed: true, members });
  for (const opts of [{ token: null }, { fetch: async () => new Response(null, { status: 401 }) }]) {
    const c = fixture(opts); await c.controller.restore(); expect(c.replacements).toEqual(['/?site=example&to=people&lang=en']);
  }
  for (const [status, message] of [[403, peopleCopy.en.forbidden], [502, peopleCopy.en.loadFailed]] as const) {
    const c = fixture({ fetch: async () => new Response(null, { status }) });
    await c.controller.restore(); expect(c.state).toMatchObject({ allowed: false, message });
  }
});

for (const locale of ['fr', 'en', 'es'] as const) {
  test(`add, renew, unchanged, mail failure, refresh failure, limits, and remove outcomes in ${locale}`, async () => {
    const text = peopleCopy[locale];
    let getStatus = 200, postStatus = 200, postBody: Record<string, unknown> = { success: true, outcome: 'added', emailSent: true };
    const row: MemberRow = { id: 'e1', email: 'emp@example.test', role: 'employee', status: 'expired', lastEdit: null };
    const f = fixture({
      locale,
      fetch: async (_url, init) => {
        const method = init?.method ?? 'GET';
        if (method === 'GET') return Response.json(getStatus === 200 ? [row] : {}, { status: getStatus });
        return method === 'DELETE' ? Response.json({ success: true }) : Response.json(postBody, { status: postStatus });
      }
    });
    await f.controller.restore();
    f.controller.setEmail('emp@example.test'); f.controller.startAdd(); expect(f.state.adding).toBe(true);
    await f.controller.change('POST'); expect(f.state).toMatchObject({ message: text.added, shareLink: false });

    postBody = { success: true, outcome: 'added', emailSent: false }; getStatus = 502;
    await f.controller.change('POST'); expect(f.state).toMatchObject({ message: text.mail, shareLink: true, loadFailure: text.loadFailed });

    getStatus = 200; postBody = { success: true, outcome: 'unchanged', status: 'pending', emailSent: false };
    await f.controller.change('POST'); expect(f.state).toMatchObject({ message: text.pendingInvitation, shareLink: false, loadFailure: '' });

    postBody = { success: true, outcome: 'unchanged', status: 'active', emailSent: false };
    await f.controller.change('POST'); expect(f.state.message).toBe(text.unchanged);

    f.controller.renew(row.email); expect(f.state).toMatchObject({ adding: true, email: row.email });
    postBody = { success: true, outcome: 'renewed', emailSent: false };
    await f.controller.change('POST'); expect(f.state).toMatchObject({ message: text.renewedMail, shareLink: true });

    postStatus = 409; await f.controller.change('POST'); expect(f.state.message).toBe(text.full);
    postStatus = 429; await f.controller.change('POST'); expect(f.state.message).toBe(text.rate);

    f.controller.askRemove(row); expect(f.state.removing?.id).toBe(row.id);
    expect(await f.controller.change('DELETE', row.id)).toBe(true);
    expect(f.state).toMatchObject({ message: text.done, removing: undefined });
  });
}
