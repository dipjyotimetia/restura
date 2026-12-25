import { randomUUID } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { Readable } from 'node:stream';
import { text as streamText } from 'node:stream/consumers';
import { resolveNodeEnvProxy } from '@shared/protocol/env-proxy';
import { flattenHeaders } from '@shared/protocol/header-utils';
import { checkHttpMethod } from '@shared/protocol/http-method';
import { UPSTREAM_IDLE_TIMEOUTS } from '@shared/protocol/proxy-limits';
import type { Fetcher, FetcherRequest, FetcherResponse } from '@shared/protocol/types';
import { assertResolvedAddressAllowed, loopbackName } from '@shared/protocol/url-validation';
import { Agent, type Dispatcher, request as undiciRequest } from 'undici';
import {
  envProxyConfigured,
  envProxyDispatcher,
  proxyDispatcher,
  proxyTlsOptions,
} from './envProxy';
import { decodeResponseBody } from './responseDecode';

type LookupCallback = (
  err: NodeJS.ErrnoException | Error | null,
  address: string | LookupAddress[],
  family?: number
) => void;

/**
 * The `lookup` every direct CLI connection dials through: every address a
 * host name resolves to must pass the shared SSRF guard (cloud metadata and
 * private ranges refused; loopback only with `--allow-localhost`) — the CLI
 * side of self-host's `dns-guard-node.ts` and the desktop DNS guard. The check
 * runs on the answer that is actually dialled, so a name such as
 * `169.254.169.254.nip.io` cannot slip past the string-level `validateURL`.
 * (Literal IPs never reach a lookup; `validateURL` already checked them.)
 */
export function guardedLookup(allowLocalhost: boolean, label = 'Host', allowPrivateIps = false) {
  return (hostname: string, options: unknown, maybeCallback?: LookupCallback): void => {
    const callback = (typeof options === 'function' ? options : maybeCallback) as LookupCallback;
    const wantsAll = (options as { all?: boolean } | undefined)?.all === true;
    dnsLookup(loopbackName(hostname), { all: true, verbatim: true }, (err, records) => {
      if (err) return callback(err, wantsAll ? [] : '');
      try {
        if (records.length === 0) throw new Error(`${label} ${hostname} did not resolve`);
        for (const record of records) {
          assertResolvedAddressAllowed(hostname, record.address, {
            allowLocalhost,
            // `--allow-private-ips` opens RFC1918 / CGNAT / link-local answers
            // only: loopback stays behind `--allow-localhost`, cloud metadata
            // is refused unconditionally by the shared guard.
            allowPrivateLiteralHost: allowPrivateIps,
            loopbackNeedsLocalhost: true,
          });
        }
      } catch (guardError) {
        return callback(guardError as Error, wantsAll ? [] : '');
      }
      const first = records[0] as LookupAddress;
      if (wantsAll) return callback(null, records);
      return callback(null, first.address, first.family);
    });
  };
}

/**
 * Escape a field name or filename for a quoted `Content-Disposition` parameter
 * the way browsers and undici's FormData encoder do (LF → %0A, CR → %0D,
 * `"` → %22), so a name cannot close the quote or inject header lines.
 */
export function escapeDispositionToken(value: string): string {
  return value.replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/"/g, '%22');
}

/**
 * Serialise a WHATWG `FormData` to a `multipart/form-data` body. undici's
 * low-level `request` does not encode FormData itself, so the shared body
 * builder's FormData (text fields + file Blobs) is turned into raw bytes here.
 */
async function serializeMultipart(
  fd: FormData
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const boundary = `----restura${randomUUID().replace(/-/g, '')}`;
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  // FormData is iterable at runtime; the cast sidesteps the lib.dom vs
  // @types/node FormData type clash (the Node global lacks `.entries()`).
  for (const [name, value] of fd as unknown as Iterable<[string, string | File]>) {
    parts.push(enc.encode(`--${boundary}\r\n`));
    if (typeof value === 'string') {
      parts.push(
        enc.encode(
          `Content-Disposition: form-data; name="${escapeDispositionToken(name)}"\r\n\r\n${value}\r\n`
        )
      );
    } else {
      const file = value as File;
      const ct = file.type || 'application/octet-stream';
      const filename = file.name || 'file';
      parts.push(
        enc.encode(
          `Content-Disposition: form-data; name="${escapeDispositionToken(name)}"; ` +
            `filename="${escapeDispositionToken(filename)}"\r\n` +
            `Content-Type: ${ct}\r\n\r\n`
        )
      );
      parts.push(new Uint8Array(await file.arrayBuffer()));
      parts.push(enc.encode('\r\n'));
    }
  }
  parts.push(enc.encode(`--${boundary}--\r\n`));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return { bytes: out, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** TLS knobs the CLI can apply to outbound HTTPS (custom CA, mTLS, insecure). */
export interface TlsOptions {
  /** false = skip server-cert verification (self-signed / staging). */
  rejectUnauthorized?: boolean;
  /** PEM CA bundle to trust (private CA). */
  ca?: string;
  /** PEM client certificate (mTLS). */
  cert?: string;
  /** PEM client private key (mTLS). */
  key?: string;
  /** Passphrase for an encrypted client key. */
  passphrase?: string;
}

/**
 * Build the undici dispatcher for a run from its TLS options and/or an explicit
 * HTTP(S) proxy. Returns undefined when neither is set, so undici's global
 * dispatcher is used (which still honours the HTTP_PROXY/HTTPS_PROXY/NO_PROXY
 * env vars via the `envProxyDispatcher` installed in `index.ts`). Created once
 * per run.
 *
 * When a proxy is given, TLS options apply to the tunnelled upstream connection
 * (`requestTls`), and likewise through the env-var proxy without `--proxy`.
 */
export function tlsConnectOptions(tls?: TlsOptions): Record<string, unknown> {
  const connect: Record<string, unknown> = {};
  if (tls?.rejectUnauthorized !== undefined) connect.rejectUnauthorized = tls.rejectUnauthorized;
  if (tls?.ca) connect.ca = tls.ca;
  if (tls?.cert) connect.cert = tls.cert;
  if (tls?.key) connect.key = tls.key;
  if (tls?.passphrase) connect.passphrase = tls.passphrase;
  return connect;
}

/** Dials through the SSRF-guarded lookup, or the `HTTP(S)_PROXY` env proxy when set. */
export function directDispatcher(
  connect: Record<string, unknown>,
  allowLocalhost: boolean,
  allowPrivateIps: boolean
): Dispatcher {
  const guarded = { ...connect, lookup: guardedLookup(allowLocalhost, 'Host', allowPrivateIps) };
  return envProxyConfigured() ? envProxyDispatcher(guarded) : new Agent({ connect: guarded });
}

export function buildDispatcher(
  tls?: TlsOptions,
  proxy?: string,
  allowLocalhost = false,
  allowPrivateIps = false
): Dispatcher | undefined {
  const connect = tlsConnectOptions(tls);
  const hasTls = Object.keys(connect).length > 0;
  // Through a proxy the proxy resolves the target, so no lookup applies here.
  if (proxy) {
    return proxyDispatcher(proxy, {
      proxyConnect: proxyTlsOptions(connect.ca),
      ...(hasTls ? { requestTls: connect } : {}),
    });
  }
  if (hasTls) {
    return directDispatcher(connect, allowLocalhost, allowPrivateIps);
  }
  return undefined;
}

const guardedDispatchers = new Map<string, Dispatcher>();
const guardedFetchers = new Map<string, Fetcher>();
const guardKey = (allowLocalhost: boolean, allowPrivateIps: boolean) =>
  `${allowLocalhost}:${allowPrivateIps}`;

/**
 * The run-default dispatcher (no `--proxy` / TLS flags) with the SSRF-guarded
 * lookup, one per `allowLocalhost` value for the process. It keeps the
 * `HTTP(S)_PROXY` / `NO_PROXY` behaviour of the global dispatcher: proxied
 * destinations are resolved by the proxy, and direct (NO_PROXY or no env
 * proxy) destinations dial through the guarded lookup.
 */
export function guardedDefaultDispatcher(
  allowLocalhost: boolean,
  allowPrivateIps = false
): Dispatcher {
  const key = guardKey(allowLocalhost, allowPrivateIps);
  let dispatcher = guardedDispatchers.get(key);
  if (!dispatcher) {
    dispatcher = directDispatcher({}, allowLocalhost, allowPrivateIps);
    guardedDispatchers.set(key, dispatcher);
  }
  return dispatcher;
}

/** `createUndiciFetcher` over `guardedDefaultDispatcher` (the executors' default). */
export function guardedUndiciFetcher(allowLocalhost: boolean, allowPrivateIps = false): Fetcher {
  const key = guardKey(allowLocalhost, allowPrivateIps);
  let fetcher = guardedFetchers.get(key);
  if (!fetcher) {
    fetcher = createUndiciFetcher(guardedDefaultDispatcher(allowLocalhost, allowPrivateIps));
    guardedFetchers.set(key, fetcher);
  }
  return fetcher;
}

const h2Fetchers = new Map<string, Fetcher>();
const h2FetchersByTls = new WeakMap<TlsOptions, Map<string, Fetcher>>();

/**
 * A fetcher that speaks HTTP/2: ALPN prefers h2 on `https://`, and `http://`
 * uses h2c (prior knowledge). The CLI's gRPC client / bidi streams (#1099) and
 * server reflection (#1100) need it: Connect servers answer a bidi stream, and
 * reflection is one, only over HTTP/2. Same SSRF-guarded lookup and TLS flags
 * as every other connection. Through a proxy (`--proxy` or the env vars) both
 * schemes use a CONNECT tunnel, since a forward proxy speaks HTTP/1.1.
 * One per guard setting, proxy (and TLS options) for the process.
 */
export function h2UndiciFetcher(
  allowLocalhost: boolean,
  allowPrivateIps = false,
  tls?: TlsOptions,
  proxy?: string
): Fetcher {
  const key = `${guardKey(allowLocalhost, allowPrivateIps)}:${proxy ?? ''}`;
  let cache = h2Fetchers;
  if (tls) {
    cache = h2FetchersByTls.get(tls) ?? new Map();
    h2FetchersByTls.set(tls, cache);
  }
  let fetcher = cache.get(key);
  if (!fetcher) {
    const h2 = { allowH2: true, useH2c: true };
    const target = { ...tlsConnectOptions(tls), allowH2: true, preferH2: true };
    const connect = {
      ...target,
      lookup: guardedLookup(allowLocalhost, 'Host', allowPrivateIps),
    };
    const dispatcher = proxy
      ? proxyDispatcher(proxy, {
          ...h2,
          proxyTunnel: true,
          proxyConnect: proxyTlsOptions(tls?.ca),
          requestTls: target,
        })
      : envProxyConfigured()
        ? envProxyDispatcher(connect, { ...h2, proxyTunnel: true })
        : new Agent({ ...h2, connect });
    const send = createUndiciFetcher(dispatcher);
    // undici speaks only HTTP/1.1 through a SOCKS proxy; refuse one by name.
    fetcher = async (request) => {
      if (!proxy) resolveNodeEnvProxy(new URL(request.url), process.env);
      return send(request);
    };
    cache.set(key, fetcher);
  }
  return fetcher;
}

/**
 * Build a `Fetcher` backed by `undici.request`, optionally bound to a
 * `dispatcher` (e.g. one carrying TLS options). With no dispatcher it uses
 * undici's global dispatcher with normal verification.
 *
 * This is the third backend for the shared protocol layer (after the Worker's
 * `globalThis.fetch` and Electron's undici-based fetcher). It runs in plain
 * Node — no Electron, no Workers runtime — so the CLI can be installed as a
 * standalone npm package for CI use.
 *
 * Streaming: the response body is exposed both via `text()` (buffered) and
 * `body` (a `ReadableStream<Uint8Array>` adapted from undici's Node stream).
 * Callers MUST consume only one of the two — the body can only be read once.
 */
export function createUndiciFetcher(dispatcher?: Dispatcher): Fetcher {
  return async (req: FetcherRequest): Promise<FetcherResponse> => {
    // Same token/denylist policy as the shared core (#857): extension methods
    // go out verbatim; CONNECT/TRACE/TRACK and non-token strings are refused.
    const methodCheck = checkHttpMethod(req.method ?? 'GET');
    if (!methodCheck.ok) {
      throw new Error(`Method ${req.method} not supported by CLI fetcher: ${methodCheck.error}`);
    }
    const method = methodCheck.method;

    // Body coercion: undici accepts string / Buffer / Uint8Array / ReadableStream.
    // The shared protocol layer hands us BodyInit which may also be FormData
    // (multipart). We serialise FormData ourselves (undici's low-level request
    // does not) and reject the remaining exotic types (URLSearchParams / Blob /
    // stream) which the body builder never produces for the CLI.
    let body: string | Uint8Array | undefined;
    let multipartContentType: string | undefined;
    if (req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'string' || req.body instanceof Uint8Array) {
        body = req.body;
      } else if (req.body instanceof FormData) {
        const m = await serializeMultipart(req.body);
        body = m.bytes;
        multipartContentType = m.contentType;
      } else {
        throw new Error(
          'CLI fetcher only supports string, Uint8Array and FormData bodies ' +
            '(received URLSearchParams / Blob / stream)'
        );
      }
    }

    // undici accepts plain-object headers; the redirect-follower hands us a
    // Headers instance on follow-up hops, so flatten when needed. The multipart
    // content-type (with its generated boundary) is set here, not by the caller.
    const headers = flattenHeaders(req.headers);
    if (multipartContentType) headers['content-type'] = multipartContentType;
    const response = await undiciRequest(req.url, {
      method: method as Dispatcher.HttpMethod,
      headers,
      body,
      signal: req.signal,
      ...(dispatcher ? { dispatcher } : {}),
      // undici's 300 s defaults would undercut a longer per-request timeout;
      // the shared core's AbortController owns the deadline.
      ...UPSTREAM_IDLE_TIMEOUTS,
    });

    // Decode Content-Encoding (ordered list) like the Electron fetcher; once
    // decoded, content-encoding / content-length no longer describe the body.
    const responseHeaders = { ...(response.headers as Record<string, string | string[]>) };
    const { body: decodedBody, decoded } = decodeResponseBody(
      response.body,
      responseHeaders['content-encoding'],
      method,
      response.statusCode,
      typeof responseHeaders['content-length'] === 'string'
        ? responseHeaders['content-length']
        : undefined,
      req.maxResponseBytes
    );
    if (decoded) {
      delete responseHeaders['content-encoding'];
      delete responseHeaders['content-length'];
    }
    return {
      status: response.statusCode,
      statusText: response.statusText ?? '',
      headers: responseHeaders,
      text: () => streamText(decodedBody),
      contentLengthHeader: (responseHeaders['content-length'] as string | undefined) ?? null,
      body: Readable.toWeb(decodedBody) as ReadableStream<Uint8Array>,
    };
  };
}

/** Default fetcher with no custom dispatcher (undici's global, normal TLS). */
export const undiciFetcher: Fetcher = createUndiciFetcher();
