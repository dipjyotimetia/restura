/**
 * Binary-response handling shared by every backend (Worker + Electron).
 *
 * The proxy historically buffered upstream bodies via `response.text()`, which
 * UTF-8-decodes the bytes and corrupts anything that isn't text (images, PDFs,
 * fonts, archives). To let the renderer reconstruct those bytes (e.g. to preview
 * an image), the proxy now detects binary content types, reads the raw stream,
 * and base64-encodes it — tagging the response with `bodyEncoding: 'base64'`.
 *
 * Kept backend-agnostic (no Node/Worker-specific APIs): the Web
 * Streams API is available in both the Cloudflare runtime and Electron main.
 */

/**
 * Content types we keep as UTF-8 text. Everything else *with a body* is treated
 * as binary and base64-encoded. A missing/blank content type stays text — that
 * preserves the prior behaviour for the many APIs that omit it on JSON.
 *
 * `application/x-amz-json-1.0` / `-1.1` are the AWS JSON protocol types.
 *
 * Note `image/svg+xml` is intentionally text (it's markup, renders in an
 * <iframe>/inline), while raster image types fall through to binary.
 */
const TEXT_CONTENT_TYPE_RE =
  /^(?:text\/|application\/(?:json|json-seq|x-amz-json-[\d.]+|jsonl|x-jsonlines|xml|(?:x-)?javascript|(?:x-)?ecmascript|x-www-form-urlencoded|x-ndjson|graphql|graphql-response\+json|ld\+json|(?:x-)?yaml|(?:x-)?toml|(?:x-)?csv|(?:x-)?sql|x-sh|x-httpd-php|(?:x-)?tex|rtf|.*\+json|.*\+xml|.*\+yaml|.*\+toml)|image\/svg\+xml)/i;

const BOMS = [
  { label: 'utf-8', bytes: [0xef, 0xbb, 0xbf] },
  { label: 'utf-16be', bytes: [0xfe, 0xff] },
  { label: 'utf-16le', bytes: [0xff, 0xfe] },
] as const;

/** The encoding an XML declaration or an HTML `<meta charset>` names in the first 1024 bytes. */
function encodingInMarkup(contentType: string, start: Uint8Array): string | undefined {
  if (!/[/+](?:xml|html|xhtml)\b/i.test(contentType)) return undefined;
  const head = new TextDecoder('latin1').decode(start.subarray(0, 1024));
  const named =
    /^\s*<\?xml\s[^>]*?\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1] ??
    /<meta\s[^>]*?\bcharset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1];
  // Read as ASCII to get here, so the text itself is not UTF-16.
  return named && /^utf-?16/i.test(named) ? undefined : named;
}

/**
 * A decoder for a response body, chosen as browsers do: a byte order mark, the
 * charset in `Content-Type`, then what the XML or HTML text itself names. With
 * none of them, or a label the Encoding Standard does not know, it is UTF-8.
 * `start` is the beginning of the body; without it only the header counts.
 */
export function textDecoderFor(
  contentType: string | null | undefined,
  start: Uint8Array = new Uint8Array()
): TextDecoder {
  const bom = BOMS.find(({ bytes }) => bytes.every((byte, i) => start[i] === byte));
  const declared = contentType
    ? /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1]
    : undefined;
  const label = bom?.label ?? declared ?? encodingInMarkup(contentType ?? '', start);
  if (label) {
    try {
      return new TextDecoder(label);
    } catch {
      // Unknown label: fall through to UTF-8.
    }
  }
  return new TextDecoder();
}

/** A whole body as text; see {@link textDecoderFor}. */
export function decodeText(bytes: Uint8Array, contentType: string | null | undefined): string {
  return textDecoderFor(contentType, bytes).decode(bytes);
}

/**
 * Read a header value (case-insensitively) from the sanitised header record.
 * `sanitizeResponseHeaders` preserves upstream key casing, so a plain
 * `headers['content-type']` lookup is not reliable across backends.
 */
export function getHeaderCI(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) return headers[key];
  }
  return undefined;
}

/** True when a content type should be transported as base64 binary, not text. */
export function isBinaryContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const essence = contentType.split(';')[0]?.trim().toLowerCase();
  if (!essence) return false;
  return !TEXT_CONTENT_TYPE_RE.test(essence);
}

export { bytesToBase64 } from './base64';

/**
 * Drain a Web ReadableStream into a single Uint8Array, enforcing a byte cap.
 * Returns `null` (after cancelling the stream) when the cap is exceeded so the
 * caller can surface a 413 instead of buffering an unbounded body.
 */
export async function readStreamToBytes(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  const { bytes, cut } = await readStreamHead(stream, maxBytes);
  return cut ? null : bytes;
}

/** The first `maxBytes` of a stream; past them it is cancelled and `cut` is true. */
export async function readStreamHead(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<{ bytes: Uint8Array; cut: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total <= maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      chunks.push(value);
    }
    if (total > maxBytes) await reader.cancel();
  } finally {
    reader.releaseLock();
  }
  const cut = total > maxBytes;
  const bytes = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk.subarray(0, bytes.length - offset), offset);
    offset += chunk.length;
  }
  return { bytes, cut };
}

/** A response-like object: a body stream when the runtime surfaces one, else `text()`. */
export interface BoundedReadable {
  body?: ReadableStream<Uint8Array> | null;
  text: () => Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}

/**
 * Read a response body as text without buffering more than `maxBytes`, decoded
 * with the charset `contentType` declares (UTF-8 when none or unknown).
 * Streams when a body stream is available — cancelling the upstream the moment
 * the cap is crossed, so a chunked (no content-length) body can't grow the
 * isolate's memory unbounded. Falls back to `text()` + a length check only for
 * fetchers that expose no stream. Returns `null` when the body is oversize.
 */
export async function readBoundedText(
  response: BoundedReadable,
  maxBytes: number,
  contentType?: string | null
): Promise<{ text: string; bytes: number } | null> {
  if (response.body) {
    const bytes = await readStreamToBytes(response.body, maxBytes);
    if (bytes === null) return null;
    return { text: decodeText(bytes, contentType), bytes: bytes.byteLength };
  }
  if (response.arrayBuffer) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > maxBytes) return null;
    return { text: decodeText(new Uint8Array(buf), contentType), bytes: buf.byteLength };
  }
  const text = await response.text();
  const bytes = new TextEncoder().encode(text).byteLength;
  return bytes > maxBytes ? null : { text, bytes };
}
