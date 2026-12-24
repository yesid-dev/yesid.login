let cachedSecret = '';
let cachedKey: Promise<CryptoKey> | undefined;

function hmacKey(secret: string): Promise<CryptoKey> {
  if (secret === cachedSecret && cachedKey) return cachedKey;
  cachedSecret = secret;
  cachedKey = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return cachedKey;
}

/** A keyed hash, labelled by purpose: a budget can count requests, or a recovery code be checked, without storing the value. */
export async function keyedDigest(secret: string, domain: string, value: string): Promise<string> {
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(domain + ':' + value));
  return [...new Uint8Array(mac)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
