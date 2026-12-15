/**
 * Authorization codes and tokens: 32 random bytes behind a type prefix, handed to the app once and kept only as a keyed
 * digest under the domain of their own kind, so a code never verifies as a token, nor an access token as a refresh token.
 */
import { keyedDigest } from './host.ts';

const KINDS = {
  code: { prefix: 'ylogin_code_', domain: 'mcp-code' },
  access: { prefix: 'ylogin_at_', domain: 'mcp-access-token' },
  refresh: { prefix: 'ylogin_rt_', domain: 'mcp-refresh-token' }
} as const;
export type SecretKind = keyof typeof KINDS;
const BODY = /^[A-Za-z0-9_-]{43}$/;

export const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function newSecret(kind: SecretKind): string {
  return KINDS[kind].prefix + base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function hasSecretShape(kind: SecretKind, value: string): boolean {
  return value.startsWith(KINDS[kind].prefix) && BODY.test(value.slice(KINDS[kind].prefix.length));
}

export const secretDigest = (secret: string, kind: SecretKind, value: string) => keyedDigest(secret, KINDS[kind].domain, value);

export async function pkceChallenge(verifier: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/** Compares in time that depends only on the length, which is public (both sides are fixed-size digests). */
export function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

/** The body as text, or null when its declared or streamed size passes `maxBytes`. */
export async function readBounded(message: Request | Response, maxBytes: number): Promise<string | null> {
  const declared = Number(message.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) { await message.body?.cancel(); return null; }
  if (!message.body) return '';
  const reader = message.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}
