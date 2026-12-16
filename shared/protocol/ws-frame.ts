/**
 * WebSocket frame rules every backend agrees on: the per-frame size cap and
 * the hex compose format for binary frames. The app's composer, the desktop
 * handler, the Worker / self-host relays and `restura run` all import these,
 * so a frame the app accepts is the frame the CLI accepts.
 */

/**
 * Largest WebSocket frame (bytes) any backend sends or accepts. A peer
 * exceeding it is closed with 1009 (Message Too Big): the receiver sets it as
 * `ws`'s `maxPayload` so an oversize frame is refused before it is buffered.
 */
export const WS_MAX_FRAME_BYTES = 1024 * 1024;

/**
 * Parse whitespace-separated hex (the binary compose format) into bytes. Each
 * token may carry an optional `0x`/`0X` prefix and must hold whole bytes, so a
 * byte split across tokens (`4 8`) or a stray digit (`123`) is refused rather
 * than sent malformed (#912). Empty input gives an empty frame.
 */
export function parseHexBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  for (const token of hex.split(/\s+/).filter((s) => s.length > 0)) {
    const digits = token.replace(/^0x/i, '');
    if (!/^(?:[0-9a-f]{2})+$/i.test(digits)) {
      throw new Error(
        `Invalid hex token "${token}" (expected whole bytes, optional 0x prefix, e.g. "48" or "0x48")`
      );
    }
    for (let i = 0; i < digits.length; i += 2) bytes.push(parseInt(digits.slice(i, i + 2), 16));
  }
  return new Uint8Array(bytes);
}
