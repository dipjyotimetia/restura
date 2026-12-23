import { type LookupAddress, lookup as systemLookup } from 'node:dns';
import { lookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { PassThrough, pipeline, type Readable, type Transform } from 'node:stream';
import { ReadableStream } from 'node:stream/web';
import { createBrotliDecompress, createGunzip, createInflate, constants as zlib } from 'node:zlib';
import type { Fetcher, FetcherRequest } from '../../../../shared/protocol/types';
import { assertResolvedAddressAllowed } from '../../../../shared/protocol/url-validation';

export interface NodeFetcherOptions {
  allowLocalhost: boolean;
  allowPrivateIPs: boolean;
}

/**
 * SSRF guard for hostNAME targets: resolve the host and reject if any record
 * points at a private / loopback / cloud-metadata address (unless the settings
 * explicitly permit it). Returns the checked records, which are the only ones
 * the request may connect to. Undefined for literal-IP hosts, which are left to
 * `validateURL` (it already ran in `executeHttpProxy`).
 */
export async function assertHostSafe(
  rawUrl: string,
  opts: NodeFetcherOptions
): Promise<LookupAddress[] | undefined> {
  let hostname: string;
  try {
    hostname = new URL(rawUrl).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return undefined; // executeHttpProxy's validateURL already rejects unparseable URLs
  }
  if (hostname === '' || isIP(hostname) !== 0) return undefined;

  const records = await lookup(hostname, { all: true });
  if (records.length === 0) throw new Error(`No address found for ${hostname}`);
  for (const { address } of records) {
    assertResolvedAddressAllowed(hostname, address, {
      allowLocalhost: opts.allowLocalhost,
      allowPrivateLiteralHost: opts.allowPrivateIPs,
    });
  }
  return records;
}

/**
 * Answers for `host` with the records that were checked, so a name that changes
 * its address between the check and the connection (DNS rebinding) gains
 * nothing. Another name can only be a proxy's: a request never leaves its host.
 */
function checkedLookup(host: string, records: LookupAddress[]): LookupFunction {
  return (hostname, options, callback) => {
    if (hostname !== host) {
      systemLookup(hostname, options, callback);
      return;
    }
    const first = records[0];
    if (options.all) callback(null, records);
    else callback(null, first?.address ?? '', first?.family);
  };
}

/** Rejects as soon as `signal` aborts; the DNS lookup itself can't be stopped. */
function untilAborted<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** A server may cut the stream off without the final block, as browsers accept. */
const LENIENT = { flush: zlib.Z_SYNC_FLUSH, finishFlush: zlib.Z_SYNC_FLUSH };

function decoderFor(encoding: string): Transform | undefined {
  switch (encoding.trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return createGunzip(LENIENT);
    case 'deflate':
      return createInflate(LENIENT);
    case 'br':
      return createBrotliDecompress({
        flush: zlib.BROTLI_OPERATION_FLUSH,
        finishFlush: zlib.BROTLI_OPERATION_FLUSH,
      });
    default:
      return undefined;
  }
}

/** The body as `fetch` would give it: decoded, or null where there can be none. */
function decodedBody(method: string, res: http.IncomingMessage): Readable | null {
  const status = res.statusCode ?? 0;
  if (method === 'HEAD' || status === 204 || status === 304) {
    res.resume();
    return null;
  }
  const decoders = (res.headers['content-encoding'] ?? '').split(',').reverse().map(decoderFor);
  const known = decoders.filter((decoder) => decoder !== undefined);
  // An encoding nobody here can read is passed on as it came.
  if (known.length === 0 || known.length < decoders.length) return res;
  const out = new PassThrough();
  // `pipeline` carries an error in any step, or a cancelled read, to all of them.
  pipeline([res, ...known, out], () => undefined);
  return out;
}

function toHeaders(raw: readonly string[]): Headers {
  const headers = new Headers();
  for (let i = 0; i + 1 < raw.length; i += 2) {
    try {
      headers.append(raw[i] ?? '', raw[i + 1] ?? '');
    } catch {
      /* a header the web API can't hold */
    }
  }
  return headers;
}

async function openRequest(
  req: FetcherRequest,
  records: LookupAddress[] | undefined
): Promise<http.IncomingMessage> {
  const url = new URL(req.url);
  const headers = new Headers(req.headers);
  let body: Buffer | undefined;
  if (req.body !== undefined) {
    const encoded = new Response(req.body);
    body = Buffer.from(await encoded.arrayBuffer());
    const type = encoded.headers.get('content-type');
    if (type && !headers.has('content-type')) headers.set('content-type', type);
  }
  // What `fetch` adds by itself.
  if (!headers.has('accept')) headers.set('accept', '*/*');
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate, br');
  if (!headers.has('user-agent')) headers.set('user-agent', 'node');
  if (body || /^(?:POST|PUT|PATCH)$/i.test(req.method)) {
    headers.set('content-length', String(body?.length ?? 0));
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const options: https.RequestOptions = {
    method: req.method,
    headers: Object.fromEntries(headers),
    signal: req.signal,
    // A pooled connection may have been made without the check. VS Code still
    // applies its proxy and certificate settings to a request without an agent.
    agent: false,
    ...(records ? { lookup: checkedLookup(hostname, records) } : {}),
  };
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? https.request : http.request;
    const request = send(url, options, resolve);
    request.on('error', reject);
    // Node drops an answer it can't use (101) with a close and no error.
    request.on('close', () => reject(new Error('The server closed the connection')));
    request.end(body);
  });
}

/**
 * Build a `Fetcher` for the VS Code Node extension host — the "4th backend" in
 * Restura's one-renderer-N-backends model. Uses `node:http(s)` rather than the
 * global `fetch`, which has no way to say which address to connect to. It never
 * follows a redirect: the shared redirect-follower owns that and calls this
 * fetcher per hop, so every redirect target is checked too.
 */
export function createNodeFetcher(opts: NodeFetcherOptions): Fetcher {
  return async (req) => {
    const records = await untilAborted(assertHostSafe(req.url, opts), req.signal);
    const res = await openRequest(req, records);
    const headers = toHeaders(res.rawHeaders);
    const stream = decodedBody(req.method.toUpperCase(), res);
    // Only read from: a Response refuses a body for some of the statuses seen here.
    const reader = new Response(stream && (ReadableStream.from(stream) as unknown as BodyInit));
    return {
      status: res.statusCode ?? 0,
      statusText: res.statusMessage ?? '',
      headers,
      text: () => reader.text(),
      arrayBuffer: () => reader.arrayBuffer(),
      contentLengthHeader: headers.get('content-length'),
      body: reader.body,
    };
  };
}
