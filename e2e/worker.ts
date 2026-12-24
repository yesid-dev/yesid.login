// Test-only entry selected explicitly by the local browser runner. Never deployed.
import worker from '../src/index.ts';
import type { Env } from '../src/env.ts';
import { fakeGithub } from './github.ts';

let origin = '';
/** Answers a translation request the way Gemini does: each text, marked. */
async function fakeGemini(request: Request): Promise<Response> {
  const { contents } = await request.json() as { contents: { parts: { text: string }[] }[] };
  const texts = JSON.parse(contents[0].parts[0].text.match(/\[.*\]/s)![0]) as string[];
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(texts.map(text => `${text} (translated)`)) }] } }] });
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  if (request.url === 'https://api.resend.com/emails') return Response.json({});
  if (request.url.startsWith('https://generativelanguage.googleapis.com/')) return fakeGemini(request);
  const github = await fakeGithub(request, origin);
  if (github) return github;
  throw new Error('Outbound network disabled in browser E2E');
}) as typeof fetch;
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    origin = url.origin;
    // Managed translation is on for the one Site whose Editor really runs.
    return worker.fetch(request, url.pathname.startsWith('/saves/') ? { ...env, GEMINI_API_KEY: 'fake-local-only' } : env, ctx);
  },
  scheduled: worker.scheduled
};
