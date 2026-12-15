/**
 * A minimal software authenticator for tests: one P-256 key, a `none` attestation for registration and a signed
 * assertion for sign-in, shaped like the JSON a browser sends, so the real passkey plugin verifies them.
 */
const encoder = new TextEncoder();

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const sha256 = async (bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

/** Just enough CBOR: small integers, byte and text strings, and maps. */
function cbor(value: unknown): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  const head = (major: number, n: number) => { if (n < 24) out.push((major << 5) | n); else if (n < 256) out.push((major << 5) | 24, n); else out.push((major << 5) | 25, n >> 8, n & 0xff); };
  const encode = (v: unknown): void => {
    if (typeof v === 'number') v >= 0 ? head(0, v) : head(1, -1 - v);
    else if (typeof v === 'string') { const bytes = encoder.encode(v); head(3, bytes.length); out.push(...bytes); }
    else if (v instanceof Uint8Array) { head(2, v.length); out.push(...v); }
    else if (v instanceof Map) { head(5, v.size); for (const [key, item] of v) { encode(key); encode(item); } }
    else throw new Error('unsupported CBOR value');
  };
  encode(value);
  return new Uint8Array(out);
}

/** WebCrypto signs ECDSA as r||s; WebAuthn carries DER. */
function der(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const integer = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    const trimmed = bytes.slice(start);
    const body = trimmed[0] & 0x80 ? concat(new Uint8Array([0]), trimmed) : trimmed;
    return concat(new Uint8Array([0x02, body.length]), body);
  };
  const sequence = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)));
  return concat(new Uint8Array([0x30, sequence.length]), sequence);
}

export interface SoftwarePasskey { id: string; register(challenge: string, origin?: string): Promise<unknown>; assert(challenge: string, origin?: string): Promise<unknown> }

export async function softwarePasskey(rpId: string, defaultOrigin: string): Promise<SoftwarePasskey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const id = base64Url(credentialId);
  const rpIdHash = await sha256(encoder.encode(rpId));
  let counter = 0;
  const clientData = (type: string, challenge: string, origin: string) => encoder.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    id,
    async register(challenge, origin = defaultOrigin) {
      const coseKey = cbor(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, raw.slice(1, 33)], [-3, raw.slice(33, 65)]]));
      // Flags: user present, user verified, attested credential data.
      const authData = concat(rpIdHash, new Uint8Array([0x45, 0, 0, 0, 0]), new Uint8Array(16), new Uint8Array([0, credentialId.length]), credentialId, coseKey);
      const attestationObject = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
      return { id, rawId: id, type: 'public-key', response: { clientDataJSON: base64Url(clientData('webauthn.create', challenge, origin)), attestationObject: base64Url(attestationObject), transports: ['internal'] }, clientExtensionResults: {} };
    },
    async assert(challenge, origin = defaultOrigin) {
      counter += 1;
      // Flags: user present and user verified.
      const authData = concat(rpIdHash, new Uint8Array([0x05, counter >>> 24, (counter >>> 16) & 0xff, (counter >>> 8) & 0xff, counter & 0xff]));
      const clientDataJSON = clientData('webauthn.get', challenge, origin);
      const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, concat(authData, await sha256(clientDataJSON))));
      return { id, rawId: id, type: 'public-key', response: { clientDataJSON: base64Url(clientDataJSON), authenticatorData: base64Url(authData), signature: base64Url(der(signature)) }, clientExtensionResults: {} };
    }
  };
}
