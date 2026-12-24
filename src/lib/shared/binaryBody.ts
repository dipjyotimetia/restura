/**
 * Renderer-side helpers for `Response.bodyEncoding === 'base64'` bodies.
 * The proxy base64-encodes binary responses (see shared/protocol/binary.ts);
 * the renderer decodes here to build Blobs for download or preview.
 */

/** Decode a base64 string to raw bytes. Tolerates an accidental data: prefix. */
export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
