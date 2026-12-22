/**
 * Bytes to base64, for every runtime.
 *
 * Building a binary string for `btoa` takes about 0.7 s for a 10 MB response
 * on Node, all of it blocking the event loop. Use the runtime's own encoder
 * where there is one: `Uint8Array.prototype.toBase64` (Chromium 140+, workerd,
 * Node 25+) or Node's `Buffer`. Same output either way: standard alphabet,
 * padded.
 */

interface NativeBase64 {
  toBase64?: () => string;
}

interface NodeBufferLike {
  from(
    buffer: ArrayBufferLike,
    byteOffset: number,
    length: number
  ): { toString(encoding: 'base64'): string };
}

const CHUNK = 0x8000; // 32k: comfortably under the spread-argument limit

export function bytesToBase64(bytes: Uint8Array): string {
  const native = bytes as NativeBase64;
  if (typeof native.toBase64 === 'function') return native.toBase64();
  const nodeBuffer = (globalThis as { Buffer?: NodeBufferLike }).Buffer;
  if (typeof nodeBuffer?.from === 'function') {
    return nodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** Standard base64 to bytes; throws on invalid input, like `atob`. */
export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}
