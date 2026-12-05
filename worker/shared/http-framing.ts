/**
 * Runtime-neutral HTTP/1.1 framing for the upstream-proxy twins
 * (`tcp-proxy.ts` on Cloudflare sockets, `tcp-proxy-node.ts` on node:net/tls).
 * Web APIs only (Uint8Array, TextEncoder, Response, Headers), so both twins
 * share one byte-level behaviour; socket I/O stays in the twins.
 */

const ENCODER = new TextEncoder();

/** One response head: status line plus header fields. */
export interface ResponseHead {
  statusLine: string;
  /** Lower-cased names; a repeated field keeps its last value. */
  headers: Record<string, string>;
  /** Every field in wire order with duplicates kept (repeated Set-Cookie, #855). */
  headerList: Array<[string, string]>;
}

/**
 * Normalise HeadersInit (Record | Headers | [k, v][]) into a fresh plain Record.
 * `Object.entries(new Headers())` yields [] — the redirect follower passes a
 * Headers instance, so without this every redirected hop would drop its headers.
 */
export function toRecord(input: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  if (input instanceof Headers) {
    input.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(input)) {
    for (const [k, v] of input) out[k] = v;
    return out;
  }
  return Object.assign(out, input);
}

/**
 * `HTTP/1.1 200 OK` → 200. Exact-matches the second token (a reason phrase
 * such as `502 Backend 200 unavailable` must not read as 200); an unparseable
 * line maps to 502.
 */
export function parseStatusCode(statusLine: string): number {
  const token = statusLine.split(' ')[1];
  if (!token) return 502;
  const n = Number.parseInt(token, 10);
  return Number.isNaN(n) ? 502 : n;
}

/** 1xx, 204 and 304 never carry a body on the wire (RFC 9112 §6.3). */
export function isBodylessStatus(code: number): boolean {
  return (code >= 100 && code < 200) || code === 204 || code === 304;
}

/**
 * Parse a decoded header section (everything before the blank line, without
 * the terminating CRLFCRLF). Lines without a colon are ignored; names are
 * lower-cased and names/values trimmed.
 */
export function parseResponseHead(headText: string): ResponseHead {
  const lines = headText.split('\r\n');
  const headers: Record<string, string> = {};
  const headerList: Array<[string, string]> = [];
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers[name] = value;
    headerList.push([name, value]);
  }
  return { statusLine: lines[0] ?? '', headers, headerList };
}

/** Cap on the bytes before the final head ends (interim 1xx heads included). */
const MAX_HEAD_BYTES = 64 * 1024;

/** The final (non-1xx) response head plus where and how its body is framed. */
export interface FinalHead extends ResponseHead {
  /** Byte offset of the first body byte. */
  bodyStart: number;
  contentLength: number | null;
  /** 204 / 304, or any response to HEAD: nothing follows the head. */
  bodyless: boolean;
}

/** Offset of the first CRLFCRLF at or after `from`, or -1. */
function indexOfHeadEnd(bytes: Uint8Array, from: number): number {
  for (let i = from; i + 3 < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) {
      return i;
    }
  }
  return -1;
}

/**
 * ISO-8859-1: each octet becomes the code point of the same value (Node's
 * 'latin1'). `TextDecoder('latin1')` is windows-1252 and would map 0x80–0x9F
 * above U+00FF, which Headers rejects.
 */
function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x2000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  }
  return out;
}

/**
 * Find the final response head in the bytes received so far, or null while it
 * is incomplete. The delimiter is found on raw bytes and the head decoded as
 * Latin-1, so non-ASCII header octets neither shift the body offset nor
 * become code points Headers rejects. Interim 1xx heads (100 Continue, 103
 * Early Hints) are skipped; 101 fails, since the request never asks to upgrade.
 * A response to HEAD never has a body whatever its Content-Length (RFC 9112
 * §6.3), so `requestMethod` must be the method that was sent.
 */
export function findFinalHead(bytes: Uint8Array, requestMethod?: string): FinalHead | null {
  let start = 0;
  for (;;) {
    const end = indexOfHeadEnd(bytes, start);
    if (end === -1) {
      if (bytes.length > MAX_HEAD_BYTES) throw new Error('Upstream response head too large');
      return null;
    }
    const head = parseResponseHead(decodeLatin1(bytes.subarray(start, end)));
    const status = parseStatusCode(head.statusLine);
    if (status === 101) throw new Error('Upstream switched protocols (101) without an upgrade');
    if (status >= 200 || status < 100) {
      // Transfer-Encoding overrides Content-Length (RFC 9112 §6.3): the body
      // then runs to EOF (`Connection: close`) and is de-chunked afterwards.
      const cl =
        head.headers['transfer-encoding'] === undefined
          ? head.headers['content-length']
          : undefined;
      const n = cl === undefined ? Number.NaN : Number.parseInt(cl, 10);
      return {
        ...head,
        bodyStart: end + 4,
        contentLength: Number.isNaN(n) ? null : n,
        bodyless: isBodylessStatus(status) || requestMethod === 'HEAD',
      };
    }
    start = end + 4;
  }
}

/** Whether `received` bytes (head included) complete the response before EOF. */
export function isBodyComplete(head: FinalHead, received: number): boolean {
  if (head.bodyless) return true;
  return head.contentLength !== null && received - head.bodyStart >= head.contentLength;
}

/** The body inside `all` (head + body bytes); a view, not a copy. */
export function sliceBody(all: Uint8Array, head: FinalHead): Uint8Array {
  if (head.bodyless) return new Uint8Array(0);
  const end = head.contentLength === null ? undefined : head.bodyStart + head.contentLength;
  return all.subarray(head.bodyStart, end);
}

/**
 * At EOF: a cancelled read, a missing head or a body shorter than its
 * Content-Length is an error, never a partial response.
 */
export function assertCompleteAtEof(
  head: FinalHead | null,
  received: number,
  signal: AbortSignal
): asserts head is FinalHead {
  if (signal.aborted) throw new Error('Aborted');
  if (!head) throw new Error('Upstream closed before response headers');
  const got = received - head.bodyStart;
  if (!head.bodyless && head.contentLength !== null && got < head.contentLength) {
    throw new Error(`Upstream closed after ${got} of ${head.contentLength} body bytes`);
  }
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  return Object.keys(headers).some((k) => k.toLowerCase() === name);
}

function deleteHeader(headers: Record<string, string>, name: string): void {
  for (const k of Object.keys(headers)) if (k.toLowerCase() === name) delete headers[k];
}

/**
 * Serialise a fetch body to the exact bytes framed on the wire and set the
 * matching Content-Length (replacing any caller value, any case) — mutates
 * `headers`. Strings are UTF-8 encoded; byte views pass through without a
 * copy; anything else (FormData, Blob, URLSearchParams, streams) goes through
 * `new Response(body)`, which yields the bytes and the Content-Type fetch()
 * would send (the multipart boundary for FormData) — set only when the caller
 * set none. A null/undefined body returns undefined and leaves headers alone.
 */
export async function frameBody(
  body: RequestInit['body'],
  headers: Record<string, string>
): Promise<Uint8Array | undefined> {
  if (body == null) return undefined;
  let bytes: Uint8Array;
  if (typeof body === 'string') {
    bytes = ENCODER.encode(body);
  } else if (body instanceof Uint8Array) {
    bytes = body;
  } else if (body instanceof ArrayBuffer) {
    bytes = new Uint8Array(body);
  } else {
    const serialised = new Response(body);
    const contentType = serialised.headers.get('content-type');
    if (contentType && !hasHeader(headers, 'content-type')) headers['Content-Type'] = contentType;
    bytes = new Uint8Array(await serialised.arrayBuffer());
  }
  deleteHeader(headers, 'content-length');
  headers['Content-Length'] = String(bytes.byteLength);
  return bytes;
}

/**
 * The absolute-form request target an HTTP proxy takes (RFC 9112 3.2.2):
 * the URL without its `#fragment`, which is client-side only and never sent.
 */
export function absoluteFormTarget(url: URL): string {
  const copy = new URL(url.href);
  copy.hash = '';
  return copy.href;
}

/**
 * Frame `METHOD target HTTP/1.1`, headers and body. `target` is origin-form
 * (`/path?q`) through a tunnel or absolute-form through an HTTP proxy. `Host`
 * is always `authority`, written first; any caller Host (any case) is skipped
 * so the wire never carries two Host fields. Every header goes through
 * `Headers` validation first (token name; no CR/LF/NUL; octets only) and the
 * head is written as Latin-1, the bytes fetch() itself would send.
 */
export function encodeRequest(
  method: string,
  target: string,
  authority: string,
  headers: Record<string, string>,
  bodyBytes?: Uint8Array
): Uint8Array {
  // Each tunnel carries exactly one request. `Connection: close` makes the
  // upstream end the connection after the response, which is what the
  // no-Content-Length read path (read to EOF) relies on; without it a
  // keep-alive server never closes and the request waits for the timeout.
  let raw = `${method} ${target} HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n`;
  for (const [k, v] of Object.entries(headers)) {
    const name = k.toLowerCase();
    if (name !== 'host' && name !== 'connection') raw += `${k}: ${checkedHeaderValue(k, v)}\r\n`;
  }
  raw += '\r\n';
  const head = encodeLatin1(raw);
  if (!bodyBytes || bodyBytes.length === 0) return head;
  const wire = new Uint8Array(head.length + bodyBytes.length);
  wire.set(head);
  wire.set(bodyBytes, head.length);
  return wire;
}

/**
 * The value `Headers` would store for one field (edge whitespace trimmed), or
 * throw if the name is not a token or the value carries CR/LF/NUL or code
 * points above U+00FF — anything that could forge lines on the proxy socket.
 * The message names the header only: the value may be a credential.
 */
function checkedHeaderValue(name: string, value: string): string {
  try {
    return new Headers([[name, value]]).get(name) ?? '';
  } catch {
    throw new Error(`Invalid request header "${name}": not a valid HTTP field`);
  }
}

/** Code points ≤ U+00FF to the same octets (inputs are Headers-validated). */
function encodeLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

/**
 * Build the fetch Response from a parsed reply. Null-body statuses (204, 205,
 * 304) get a null body — the Response constructor throws otherwise — and so
 * does a response to HEAD, as fetch() gives it. Headers come from the ordered
 * list so repeated fields survive.
 */
export function toResponse(
  statusLine: string,
  headerList: Array<[string, string]>,
  body: Uint8Array,
  requestMethod?: string
): Response {
  const status = parseStatusCode(statusLine);
  // Fetch's null-body statuses (Response() throws on a body for these). This
  // differs from isBodylessStatus on purpose: that one is the HTTP message
  // rule (1xx/204/304 carry no body on the wire), this one is what Response
  // accepts (205 included). 1xx never gets here: findFinalHead skips it.
  const nullBody = status === 204 || status === 205 || status === 304 || requestMethod === 'HEAD';
  return new Response(nullBody ? null : body, { status, headers: headerList });
}

/** Options for {@link toDecodedResponse}. */
export interface DecodeOptions {
  /** Cap on the decoded body; a larger one (a decompression bomb) throws. */
  maxBytes: number;
  /**
   * Brotli decoder for runtimes whose `DecompressionStream` lacks it (Node
   * passes zlib). Without one, a `br` body stays raw with its header kept.
   */
  brotli?: (bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>;
}

type DecompressionFormat = ConstructorParameters<typeof DecompressionStream>[0];

function tooLargeDecoded(maxBytes: number): Error {
  return new Error(`Response too large (max ${maxBytes / 1024 / 1024}MB)`);
}

function indexOfCrlf(bytes: Uint8Array, from: number): number {
  for (let i = from; i + 1 < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10) return i;
  }
  return -1;
}

/**
 * Join a `Transfer-Encoding: chunked` body (RFC 9112 §7.1). Chunk extensions
 * and trailer fields are dropped, as fetch() does. A body that ends before
 * its last (zero-size) chunk is an error, never a partial response.
 */
export function dechunk(bytes: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  let pos = 0;
  for (;;) {
    const lineEnd = indexOfCrlf(bytes, pos);
    if (lineEnd === -1) throw new Error('Upstream closed inside a chunked body');
    const sizeText = decodeLatin1(bytes.subarray(pos, lineEnd)).split(';', 1)[0]?.trim() ?? '';
    if (!/^[0-9a-fA-F]+$/.test(sizeText)) throw new Error('Malformed chunk size from upstream');
    const size = Number.parseInt(sizeText, 16);
    pos = lineEnd + 2;
    if (size === 0) break;
    if (pos + size + 2 > bytes.length) throw new Error('Upstream closed inside a chunked body');
    parts.push(bytes.subarray(pos, pos + size));
    total += size;
    pos += size + 2;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function runDecompression(
  format: string,
  bytes: Uint8Array,
  maxBytes: number
): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream(format as DecompressionFormat));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLargeDecoded(maxBytes);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function supportsFormat(format: string): boolean {
  try {
    new DecompressionStream(format as DecompressionFormat);
    return true;
  } catch {
    return false;
  }
}

/** Decode one content-coding, or return null when this runtime cannot. */
async function decodeCoding(
  coding: string,
  bytes: Uint8Array,
  options: DecodeOptions
): Promise<Uint8Array | null> {
  if (coding === 'gzip' || coding === 'x-gzip') {
    return runDecompression('gzip', bytes, options.maxBytes);
  }
  if (coding === 'deflate') {
    // RFC 9110 says zlib-wrapped; some servers send raw deflate anyway.
    try {
      return await runDecompression('deflate', bytes, options.maxBytes);
    } catch (err) {
      if (err instanceof Error && /too large/i.test(err.message)) throw err;
      return runDecompression('deflate-raw', bytes, options.maxBytes);
    }
  }
  if (coding === 'br') {
    if (options.brotli) {
      const out = await options.brotli(bytes);
      if (out.byteLength > options.maxBytes) throw tooLargeDecoded(options.maxBytes);
      return out;
    }
    if (supportsFormat('brotli')) return runDecompression('brotli', bytes, options.maxBytes);
    return null;
  }
  if (coding === 'identity') return bytes;
  return null;
}

/**
 * {@link toResponse}, after doing what fetch() does to a body: join a chunked
 * transfer coding and decode gzip / deflate / br content codings, dropping
 * Transfer-Encoding, Content-Encoding and Content-Length to match the bytes
 * handed on. The shared protocol core assumes every fetcher decodes. A coding
 * this runtime cannot decode stops decoding there: the rest of the body stays
 * raw and Content-Encoding keeps the codings still applied.
 */
export async function toDecodedResponse(
  statusLine: string,
  headerList: Array<[string, string]>,
  body: Uint8Array,
  requestMethod: string | undefined,
  options: DecodeOptions
): Promise<Response> {
  const status = parseStatusCode(statusLine);
  if (requestMethod === 'HEAD' || isBodylessStatus(status) || status === 205) {
    return toResponse(statusLine, headerList, body, requestMethod);
  }
  const values = (name: string) =>
    headerList
      .filter(([k]) => k.toLowerCase() === name)
      .flatMap(([, v]) => v.split(','))
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
  let bytes = body;
  let list = headerList;
  const transfer = values('transfer-encoding');
  if (transfer.includes('chunked')) {
    bytes = dechunk(bytes);
    list = list.filter(([k]) => k.toLowerCase() !== 'transfer-encoding');
  }
  const codings = values('content-encoding');
  if (codings.length > 0) {
    // Codings are listed in the order applied; undo them last-first.
    let remaining = codings.length;
    while (remaining > 0) {
      const decoded = await decodeCoding(codings[remaining - 1] ?? '', bytes, options);
      if (decoded === null) break;
      bytes = decoded;
      remaining -= 1;
    }
    if (remaining < codings.length) {
      list = list.filter(([k]) => {
        const name = k.toLowerCase();
        return name !== 'content-encoding' && name !== 'content-length';
      });
      if (remaining > 0) list.push(['Content-Encoding', codings.slice(0, remaining).join(', ')]);
    }
  }
  return toResponse(statusLine, list, bytes, requestMethod);
}
