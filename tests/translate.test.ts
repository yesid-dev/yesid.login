import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHandler } from '../src/index.ts';
import type { Env } from '../src/env.ts';
import { createExecutionContext, createTestDb } from './d1.ts';

let db: Database;
let d1: D1Database;
let calls: { url: string; init?: RequestInit }[];
let upstreamResponse: () => Response | Promise<Response>;
const originalFetch = globalThis.fetch;
const { ctx, flush } = createExecutionContext();

const validPayload = {
  system_instruction: { parts: [{ text: 'Translate French to English.' }] },
  contents: [{ parts: [{ text: '["Bonjour le monde"]' }] }],
  generationConfig: { temperature: 0.3, maxOutputTokens: 16000, responseMimeType: 'application/json' }
};

const makeEnv = (overrides: Partial<Env> = {}) => ({
  DB: d1,
  ASSETS: { fetch: () => new Response('asset') },
  BETTER_AUTH_SECRET: 'fixture-secret',
  GEMINI_API_KEY: 'test-gemini-secret-key',
  ...overrides
}) as unknown as Env;

const handler = createHandler(async request =>
  request.headers.has('Authorization')
    ? { siteSlug: 'a', id: 'a-user', name: 'Private name', email: 'private@example.test' }
    : undefined
);

const postTranslate = (
  path = '/a/api/translate',
  body: unknown = validPayload,
  options: { signed?: boolean; env?: Env; contentType?: string; method?: string } = {}
) => {
  const headers: Record<string, string> = {};
  if (options.signed !== false) headers.Authorization = 'Bearer fake-session';
  if (options.contentType !== '') headers['Content-Type'] = options.contentType ?? 'application/json';
  const method = options.method ?? 'POST';
  return handler(new Request('https://login.test' + path, {
    method,
    headers,
    body: method === 'GET' ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  }), options.env ?? makeEnv(), ctx);
};

beforeEach(() => {
  ({ db, d1 } = createTestDb());
  db.exec(`INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES ('a-user','A','a@example.test',1,NULL,0,0),('b-user','B','b@example.test',1,NULL,0,0);
    INSERT INTO site (slug,owner,repo,branch,label,installation_id) VALUES ('a','owner','a','main','Site A','fake-a'),('b','owner','b','main','Site B','fake-b');
    INSERT INTO membership (site_slug,user_id,role) VALUES ('a','a-user','owner'),('b','b-user','owner')`);
  calls = [];
  upstreamResponse = () => Response.json({
    candidates: [{ content: { parts: [{ text: '["Hello world"]' }] } }]
  });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return upstreamResponse();
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  await flush();
  globalThis.fetch = originalFetch;
  db.close();
});

test('editor page toggles managed translation attribute and CSP based on GEMINI_API_KEY', async () => {
  const withoutKey = await handler(new Request('https://login.test/a/'), makeEnv({ GEMINI_API_KEY: undefined }), ctx);
  expect(withoutKey.status).toBe(200);
  expect(await withoutKey.text()).not.toContain('data-translate="managed"');
  expect(withoutKey.headers.get('Content-Security-Policy')).toContain('https://generativelanguage.googleapis.com');

  const withKey = await handler(new Request('https://login.test/a/'), makeEnv(), ctx);
  expect(withKey.status).toBe(200);
  expect(await withKey.text()).toContain('data-translate="managed"');
  expect(withKey.headers.get('Content-Security-Policy')).not.toContain('https://generativelanguage.googleapis.com');
});

test('auth, site binding, membership and method checks block unauthorized translate calls before Gemini', async () => {
  expect((await postTranslate('/a/api/translate', validPayload, { signed: false })).status).toBe(401);
  expect((await postTranslate('/b/api/translate')).status).toBe(403);
  expect((await postTranslate('/unknown/api/translate')).status).toBe(404);
  expect((await postTranslate('/a/api/translate', undefined, { method: 'GET' })).status).toBe(405);

  db.exec("DELETE FROM membership WHERE site_slug = 'a' AND user_id = 'a-user'");
  expect((await postTranslate('/a/api/translate')).status).toBe(403);
  expect(calls).toHaveLength(0);
});

test('fails closed with 503 when GEMINI_API_KEY is unset', async () => {
  const response = await postTranslate('/a/api/translate', validPayload, { env: makeEnv({ GEMINI_API_KEY: undefined }) });
  expect(response.status).toBe(503);
  expect(calls).toHaveLength(0);
});

test('forwards validated payload with server key, clamps output tokens and strips extra fields', async () => {
  const response = await postTranslate('/a/api/translate', {
    ...validPayload,
    tools: [{ googleSearch: {} }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 999999, responseMimeType: 'application/json', candidateCount: 8 }
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const data = await response.json() as { candidates: { content: { parts: { text: string }[] } }[] };
  expect(data.candidates[0]?.content.parts[0]?.text).toBe('["Hello world"]');

  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  expect(new Headers(calls[0]!.init?.headers).get('x-goog-api-key')).toBe('test-gemini-secret-key');
  const forwarded = JSON.parse(String(calls[0]!.init?.body));
  expect(forwarded.tools).toBeUndefined();
  expect(forwarded.generationConfig).toEqual({ temperature: 0.3, maxOutputTokens: 16000, responseMimeType: 'application/json' });

  // Even when generationConfig is omitted, maxOutputTokens is still enforced server-side.
  const minimal = await postTranslate('/a/api/translate', { contents: [{ parts: [{ text: 'Salut' }] }] });
  expect(minimal.status).toBe(200);
  expect(JSON.parse(String(calls[1]!.init?.body)).generationConfig).toEqual({ maxOutputTokens: 16000 });
});

test('GEMINI_TRANSLATE_MODEL overrides the model when valid and falls back when invalid', async () => {
  await postTranslate('/a/api/translate', validPayload, { env: makeEnv({ GEMINI_TRANSLATE_MODEL: 'gemini-3.8-flash' }) });
  expect(calls[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent');

  await postTranslate('/a/api/translate', validPayload, { env: makeEnv({ GEMINI_TRANSLATE_MODEL: '../bad/model' }) });
  expect(calls[1]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
});

test('rejects non-JSON, oversized, malformed or non-text payloads before touching budget or Gemini', async () => {
  expect((await postTranslate('/a/api/translate', validPayload, { contentType: 'text/plain' })).status).toBe(415);
  expect((await postTranslate('/a/api/translate', '{bad json')).status).toBe(400);
  expect((await postTranslate('/a/api/translate', { contents: [{ parts: [{ inlineData: { mimeType: 'image/png', data: 'AA==' } }] }] })).status).toBe(400);
  expect((await postTranslate('/a/api/translate', { contents: [{ parts: [{ text: 'x'.repeat(140_000) }] }] })).status).toBe(413);
  const chunked = new Request('https://login.test/a/api/translate', {
    method: 'POST',
    headers: { Authorization: 'Bearer fake-session', 'Content-Type': 'application/json' },
    body: new ReadableStream({
      start(controller) {
        const chunk = new Uint8Array(40_000).fill(97);
        for (let i = 0; i < 4; i++) controller.enqueue(chunk);
        controller.close();
      }
    })
  });
  expect((await handler(chunked, makeEnv(), ctx)).status).toBe(413);
  expect(calls).toHaveLength(0);
  expect(db.query('SELECT count(*) AS n FROM code_budget').get()).toEqual({ n: 0 });
});

test('enforces per-site daily cap atomically and stops upstream calls once reached', async () => {
  const limitedEnv = makeEnv({ TRANSLATE_DAILY_CAP: '2' });
  expect((await postTranslate('/a/api/translate', validPayload, { env: limitedEnv })).status).toBe(200);
  expect((await postTranslate('/a/api/translate', validPayload, { env: limitedEnv })).status).toBe(200);
  const blocked = await postTranslate('/a/api/translate', validPayload, { env: limitedEnv });
  expect(blocked.status).toBe(429);
  expect(calls).toHaveLength(2);
});

test('a daily cap of 0 turns translation off for every Site', async () => {
  expect((await postTranslate('/a/api/translate', validPayload, { env: makeEnv({ TRANSLATE_DAILY_CAP: '0' }) })).status).toBe(429);
  expect(calls).toHaveLength(0);
});

test('an outage at Google costs the Site nothing, while refused payloads, its limit and lost replies count', async () => {
  const limitedEnv = makeEnv({ TRANSLATE_DAILY_CAP: '4' });
  const post = () => postTranslate('/a/api/translate', validPayload, { env: limitedEnv });
  const answer = upstreamResponse, originalError = console.error;
  console.error = () => {};
  try {
    for (const status of [503, 500, 502, 503, 400, 429]) { upstreamResponse = () => new Response('', { status }); expect((await post()).ok).toBe(false); }
    upstreamResponse = () => { throw new Error('network down'); };
    expect((await post()).status).toBe(502);
  } finally { console.error = originalError; }
  upstreamResponse = answer;
  expect((await post()).status).toBe(200);
  expect((await post()).status).toBe(429);
});

test('refunds follow the cap, and every call counts against the ceiling all Sites share', async () => {
  const originalError = console.error;
  console.error = () => {};
  upstreamResponse = () => new Response('', { status: 503 });
  try {
    for (let attempt = 0; attempt < 70; attempt += 1) await postTranslate();
  } finally { console.error = originalError; }
  // 30 refunded in the hour, then the Site's own 30 an hour.
  expect(calls).toHaveLength(60);
  const keys = db.query('SELECT count(*) AS n FROM code_budget GROUP BY key ORDER BY n').all();
  expect(keys).toEqual([{ n: 30 }, { n: 30 }, { n: 60 }]);
});

test('maps upstream errors safely without leaking upstream body or key', async () => {
  const originalError = console.error;
  const logged: unknown[][] = [];
  console.error = (...args) => { logged.push(args); };
  try {
    upstreamResponse = () => new Response('quota details with secret', { status: 429 });
    const rateLimited = await postTranslate();
    expect(rateLimited.status).toBe(429);
    expect(await rateLimited.text()).not.toContain('secret');

    upstreamResponse = () => new Response('internal upstream error with test-gemini-secret-key', { status: 500 });
    const failed = await postTranslate();
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain('test-gemini-secret-key');

    upstreamResponse = () => { throw new Error('network down'); };
    const errored = await postTranslate();
    expect(errored.status).toBe(502);
    expect(logged).toEqual([['Gemini translation refused', 500], ['Gemini translation unavailable']]);
  } finally {
    console.error = originalError;
  }
});
