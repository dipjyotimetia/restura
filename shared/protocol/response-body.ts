import {
  bytesToBase64,
  decodeText,
  isBinaryContentType,
  readBoundedText,
  readStreamHead,
  readStreamToBytes,
} from './binary';
import type { FetcherResponse } from './types';

export interface BufferedBody {
  body: string;
  size: number;
  bodyEncoding?: 'base64';
}

/** The response as it stands when a body sink is asked to take the body. */
export interface SinkHead {
  method: string;
  /** The URL that answered, after redirects. */
  url: string;
  status: number;
  headers: Record<string, string>;
  /** Body size the server announced, when the body arrives as announced. */
  total?: number;
}

/**
 * Takes a body somewhere other than memory (desktop "Send and download").
 * `undefined` declines it, and it is buffered under the size limit as usual.
 */
export type BodySink = (
  head: SinkHead,
  body: ReadableStream<Uint8Array>
) => Promise<{ size: number; pausedMs: number } | undefined>;

/**
 * Buffer a body as the text or base64 the renderer gets. `null` once it passes
 * `maxBytes`, which is checked while reading: a body without Content-Length
 * (chunked, or decompressed) must not be held whole first.
 */
export async function bufferBody(
  response: FetcherResponse,
  contentType: string | undefined,
  maxBytes: number
): Promise<BufferedBody | null> {
  // text() would decode binary bytes as UTF-8 and corrupt them.
  if (isBinaryContentType(contentType)) {
    if (response.body) {
      const bytes = await readStreamToBytes(response.body, maxBytes);
      return bytes && asBase64(bytes);
    }
    if (response.arrayBuffer) {
      const buf = await response.arrayBuffer();
      return buf.byteLength > maxBytes ? null : asBase64(new Uint8Array(buf));
    }
  }
  const bounded = await readBoundedText(response, maxBytes, contentType);
  return bounded && { body: bounded.text, size: bounded.bytes };
}

/**
 * Buffer a body up to `maxBytes` and drop the rest, for an answer that says
 * what went wrong: its start is worth more than a "too large" in its place.
 */
export async function bufferHead(
  response: FetcherResponse,
  contentType: string | undefined,
  maxBytes: number
): Promise<{ buffered: BufferedBody; cut: boolean }> {
  if (!response.body) {
    const all = await bufferBody(response, contentType, maxBytes);
    return { buffered: all ?? { body: '', size: 0 }, cut: all === null };
  }
  const { bytes, cut } = await readStreamHead(response.body, maxBytes);
  const buffered = isBinaryContentType(contentType)
    ? asBase64(bytes)
    : { body: decodeText(bytes, contentType), size: bytes.length };
  return { buffered, cut };
}

const asBase64 = (bytes: Uint8Array): BufferedBody => ({
  body: bytesToBase64(bytes),
  size: bytes.length,
  bodyEncoding: 'base64',
});
