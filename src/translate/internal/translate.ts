import { claimBudget, dailyCap, type Budget, type Claim } from '../../budget/index.ts';
import type { Env } from '../../env.ts';
import { PAGE_HEADERS } from '../../pages/index.ts';
import { denied } from '../../responses.ts';

const GEMINI_API_ORIGIN = 'https://generativelanguage.googleapis.com';
const DEFAULT_TRANSLATE_MODEL = 'gemini-3.5-flash-lite';
const MODEL_PATTERN = /^[a-z0-9][a-z0-9.-]{1,63}$/i;
const DEFAULT_SITE_HOURLY_CAP = 30;
const DEFAULT_SITE_DAILY_CAP = 100;
const DEFAULT_GLOBAL_DAILY_CAP = 500;
const MAX_BODY_BYTES = 131_072;
const MAX_CONTENT_TURNS = 8;
const MAX_PARTS_PER_TURN = 8;
const MAX_OUTPUT_TOKENS = 16_000;
const UPSTREAM_TIMEOUT_MS = 25_000;
const ALLOWED_MIME_TYPES = new Set(['application/json', 'text/plain']);
const ALLOWED_ROLES = new Set(['user', 'model']);

interface TextPart {
  text: string;
}

interface ContentTurn {
  role?: string;
  parts: TextPart[];
}

interface GenerationConfig {
  temperature?: number;
  maxOutputTokens?: number;
  responseMimeType?: string;
}

interface GenerateContentPayload {
  system_instruction?: { parts: TextPart[] };
  contents: ContentTurn[];
  generationConfig?: GenerationConfig;
}

/** Fail-closed: managed translation is active only when a server-side Gemini API key is configured. */
export const translateEnabled = (env: Pick<Env, 'GEMINI_API_KEY'>): boolean =>
  Boolean(env.GEMINI_API_KEY?.trim());

function resolveModel(env: Pick<Env, 'GEMINI_TRANSLATE_MODEL'>): string {
  const configured = env.GEMINI_TRANSLATE_MODEL?.trim();
  return configured && MODEL_PATTERN.test(configured) ? configured : DEFAULT_TRANSLATE_MODEL;
}

/** How often Google's own failures may cost a Site nothing. Beyond it they count, so retries stay bounded for every Site on the shared key. */
const REFUND_BUDGET: Budget = { name: 'translate-refund', hour: 30, day: 100 };

type TranslateEnv = Pick<Env, 'DB' | 'BETTER_AUTH_SECRET' | 'GEMINI_API_KEY' | 'GEMINI_TRANSLATE_MODEL' | 'TRANSLATE_DAILY_CAP'>;

/** One translation from this Site's cap and one from the ceiling every Site shares, or undefined when either is spent. */
async function claimTranslation(env: TranslateEnv, slug: string): Promise<Claim | undefined> {
  const day = dailyCap(env.TRANSLATE_DAILY_CAP, DEFAULT_SITE_DAILY_CAP);
  const perSite: Budget = { name: 'translate-site', hour: Math.min(DEFAULT_SITE_HOURLY_CAP, day), day };
  const everySite: Budget = { name: 'translate-global', day: Math.max(DEFAULT_GLOBAL_DAILY_CAP, day) };
  const site = await claimBudget(env, perSite, slug);
  if (!site) return undefined;
  const shared = await claimBudget(env, everySite, 'everyone');
  if (!shared) { await site.release(); return undefined; }
  return { release: async () => { await Promise.all([site.release(), shared.release()]); } };
}

function parseTextParts(raw: unknown): TextPart[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_PARTS_PER_TURN) return undefined;
  const parts: TextPart[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
    const keys = Object.keys(item);
    if (keys.length !== 1 || keys[0] !== 'text') return undefined;
    const text = (item as { text: unknown }).text;
    if (typeof text !== 'string') return undefined;
    parts.push({ text });
  }
  return parts;
}

function parseGenerateContentPayload(raw: unknown): GenerateContentPayload | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const body = raw as Record<string, unknown>;
  if (!Array.isArray(body.contents) || body.contents.length === 0 || body.contents.length > MAX_CONTENT_TURNS) return undefined;

  const contents: ContentTurn[] = [];
  for (const entry of body.contents) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
    const turn = entry as Record<string, unknown>;
    const parts = parseTextParts(turn.parts);
    if (!parts) return undefined;
    if (turn.role !== undefined && (typeof turn.role !== 'string' || !ALLOWED_ROLES.has(turn.role))) return undefined;
    contents.push(turn.role ? { role: turn.role, parts } : { parts });
  }

  const sanitized: GenerateContentPayload = { contents };

  if (body.system_instruction !== undefined) {
    if (!body.system_instruction || typeof body.system_instruction !== 'object' || Array.isArray(body.system_instruction)) return undefined;
    const parts = parseTextParts((body.system_instruction as Record<string, unknown>).parts);
    if (!parts) return undefined;
    sanitized.system_instruction = { parts };
  }

  const nextConfig: GenerationConfig = { maxOutputTokens: MAX_OUTPUT_TOKENS };
  if (body.generationConfig !== undefined) {
    if (!body.generationConfig || typeof body.generationConfig !== 'object' || Array.isArray(body.generationConfig)) return undefined;
    const cfg = body.generationConfig as Record<string, unknown>;
    if (cfg.temperature !== undefined) {
      if (typeof cfg.temperature !== 'number' || !Number.isFinite(cfg.temperature) || cfg.temperature < 0 || cfg.temperature > 2) return undefined;
      nextConfig.temperature = cfg.temperature;
    }
    if (cfg.maxOutputTokens !== undefined) {
      if (typeof cfg.maxOutputTokens !== 'number' || !Number.isFinite(cfg.maxOutputTokens) || cfg.maxOutputTokens < 1) return undefined;
      nextConfig.maxOutputTokens = Math.min(Math.floor(cfg.maxOutputTokens), MAX_OUTPUT_TOKENS);
    }
    if (cfg.responseMimeType !== undefined) {
      if (typeof cfg.responseMimeType !== 'string' || !ALLOWED_MIME_TYPES.has(cfg.responseMimeType)) return undefined;
      nextConfig.responseMimeType = cfg.responseMimeType;
    }
  }
  sanitized.generationConfig = nextConfig;

  return sanitized;
}

/** Reads a request body as UTF-8 text while bounding memory even on chunked transfers without Content-Length. */
async function readBoundedText(request: Request, maxBytes: number): Promise<string | undefined> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/** Relays a validated Sveltia editor Gemini translation call using the server-side API key. */
export async function handleTranslate(
  request: Request,
  env: TranslateEnv,
  site: { slug: string }
): Promise<Response> {
  if (!translateEnabled(env)) return denied('Translation is not enabled', 503);

  const contentType = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') return denied('JSON body required', 415);

  const declaredLength = Number(request.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) return denied('Payload too large', 413);

  const rawText = await readBoundedText(request, MAX_BODY_BYTES);
  if (rawText === undefined) return denied('Payload too large', 413);

  let parsed: unknown;
  try { parsed = JSON.parse(rawText); } catch { return denied('Invalid JSON', 400); }

  const payload = parseGenerateContentPayload(parsed);
  if (!payload) return denied('Invalid translation request', 400);

  const claim = await claimTranslation(env, site.slug);
  if (!claim) return denied('Translation rate limit reached. Try again later.', 429);

  const model = resolveModel(env);
  try {
    const upstream = await fetch(`${GEMINI_API_ORIGIN}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY!.trim()
      },
      body: JSON.stringify(payload)
    });
    if (upstream.ok) {
      return new Response(await upstream.text(), {
        status: 200,
        headers: { ...PAGE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
      });
    }
    // An outage at Google is not the Site's use. A refused payload, Google's own limit and a lost reply all count.
    if (upstream.status >= 500 && await claimBudget(env, REFUND_BUDGET, site.slug)) await claim.release();
    if (upstream.status === 429) return denied('Translation rate limit reached. Try again shortly.', 429);
    console.error('Gemini translation refused', upstream.status);
    return denied('Translation service unavailable', 502);
  } catch {
    console.error('Gemini translation unavailable');
    return denied('Translation service unavailable', 502);
  }
}
