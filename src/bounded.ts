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
