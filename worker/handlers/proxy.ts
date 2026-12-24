import { getHeaderCI } from '@shared/protocol/binary';
import { splitStreamForwardHeaders } from '@shared/protocol/header-policy';
import { checkHttpMethod } from '@shared/protocol/http-method';
import { executeHttpProxy, executeHttpProxyStreaming } from '@shared/protocol/http-proxy';
import {
  encodeHeaderSideChannel,
  isBrowserActionableStatus,
  MAX_RESPONSE_SIZE,
  PROXY_MAX_RESPONSE_HEADER,
  PROXY_STREAM_MARKER_HEADER,
  PROXY_STREAM_SIDE_CHANNEL_PREFIX,
  PROXY_UPSTREAM_HEADERS_HEADER,
  PROXY_UPSTREAM_STATUS_HEADER,
  PROXY_UPSTREAM_STATUS_TEXT_HEADER,
} from '@shared/protocol/proxy-limits';
import {
  containsAuthHandle,
  type ProxyRequestBody,
  ProxyRequestBodySchema,
  type UpstreamProxyConfig,
} from '@shared/protocol/proxy-schema';
import { isProtocolExternalSecret } from '@shared/protocol/secret-value-schema';
import {
  buildCookieHopsSideChannel,
  buildSetCookieSideChannel,
  COOKIE_HOPS_SIDE_CHANNEL_HEADER,
  SET_COOKIE_OMITTED_HEADER,
  SET_COOKIE_SIDE_CHANNEL_HEADER,
  SET_COOKIE_SIDE_CHANNEL_MAX_BYTES,
} from '@shared/protocol/set-cookie';
import type { Fetcher } from '@shared/protocol/types';
import { validateURL } from '@shared/protocol/url-validation';
import type { Context } from 'hono';
import { stream } from 'hono/streaming';
import type { StatusCode } from 'hono/utils/http-status';
import { type NodeGuardedFetch, type TcpProxyAdapter, upstreamFetch } from '../adapters';
import type { Env } from '../env';
import { isLocalDevBypass, allowPrivateIPs as readAllowPrivateIPs } from '../shared/env';
import { DEFAULT_MAX_JSON_BODY_BYTES, parseJsonBody } from '../shared/validate-body';

const MIB = 1024 * 1024;

const STREAMING_MEDIA_TYPES = new Set([
  'text/event-stream',
  'application/x-ndjson',
  'application/jsonl',
  'application/grpc-web',
]);

/**
 * True when an `{ kind: 'external' }` vault reference appears anywhere in the
 * (schema-validated, so shallow and bounded) auth descriptor. The Worker has no
 * provider profiles to resolve one against.
 */
function containsExternalSecretRef(value: unknown, depth = 0): boolean {
  if (isProtocolExternalSecret(value)) return true;
  if (depth >= 4 || value === null || typeof value !== 'object') return false;
  return Object.values(value).some((child) => containsExternalSecretRef(child, depth + 1));
}

/**
 * Token-parse the Accept header per RFC 7231 (media-type [;params][, ...])
 * and exact-match against the streaming allowlist. The previous
 * `accept.includes('text/event-stream')` check was vulnerable to
 * `Accept: text/event-stream-evil` smuggling — that matched the substring
 * and routed the request through the streaming pass-through, bypassing the
 * buffered-response size cap.
 */
function parseAcceptMediaTypes(accept: string): string[] {
  return accept
    .split(',')
    .map((entry) => entry.split(';')[0]!.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Decide whether to route through the streaming pass-through.
 *
 * `streamingMode: true` is an unconditional bypass for callers that need raw
 * byte streams (e.g. binary downloads). It is validated as a boolean by the
 * `ProxyRequestBodySchema` (Task 1.2), so a renderer cannot smuggle a
 * non-boolean value through this branch.
 */
function isStreamingRequest(body: ProxyRequestBody): boolean {
  if (body.streamingMode === true) return true;
  // Header names are case-insensitive: `ACCEPT: text/event-stream` must stream too.
  const accept = (body.headers && getHeaderCI(body.headers, 'accept')) ?? '';
  return parseAcceptMediaTypes(accept).some((mt) => STREAMING_MEDIA_TYPES.has(mt));
}

/**
 * Cloudflare's workerd only sends methods from a fixed list (standard methods,
 * PURGE, WebDAV, QUERY, …) and its Request constructor throws
 * `TypeError: Invalid HTTP method string` for any other RFC 9110 token. Probe
 * the runtime the same way fetch() would, so the hosted web proxy answers with
 * a clear 400 instead of a generic 502. Node (self-host) accepts any token,
 * so this never fires there.
 *
 * workerd also upper-cases the registered methods it does accept
 * (`propFind` goes out as `PROPFIND`); returning the runtime's own form lets
 * the shared core sign (SigV4 / Digest) exactly what goes on the wire.
 *
 * Policy failures (non-token, CONNECT/TRACE/TRACK) pass through unchanged so
 * the shared core produces its own 400.
 */
function resolveRuntimeMethod(
  method: string
): { ok: true; method: string } | { ok: false; error: string } {
  const check = checkHttpMethod(method);
  if (!check.ok) return { ok: true, method };
  try {
    return {
      ok: true,
      method: new Request('https://method-probe.invalid/', { method: check.method }).method,
    };
  } catch {
    return {
      ok: false,
      error:
        `HTTP method ${check.method} cannot be sent by the hosted web proxy — the Cloudflare ` +
        'Workers runtime supports only a fixed method list. Use the Restura desktop app or a ' +
        'self-hosted server for this method.',
    };
  }
}

function buildFetcher(
  isDev: boolean,
  upstream: UpstreamProxyConfig | undefined,
  tcpProxy: TcpProxyAdapter,
  allowPrivateIPs: boolean,
  nodeFetch?: NodeGuardedFetch
): Fetcher {
  return async (req) => {
    let response: Response;
    if (upstream) {
      // Reject hostnames with URL-injection characters before constructing the validation URL
      if (!/^[a-zA-Z0-9.\-[\]:]+$/.test(upstream.host)) {
        throw new Error('Invalid proxy host: contains illegal characters');
      }
      // Honour ALLOW_PRIVATE_IPS for the proxy-host check too — operators that
      // explicitly opt in to internal targets typically use an internal proxy.
      const proxyValidation = validateURL(`http://${upstream.host}:${upstream.port}`, {
        allowPrivateIPs,
        allowLocalhost: isDev,
      });
      if (!proxyValidation.valid) {
        throw new Error(`Invalid upstream proxy: ${proxyValidation.error}`);
      }
      const targetUrl = new URL(req.url);
      const init: RequestInit = {
        method: req.method,
        headers: req.headers,
        signal: req.signal,
        redirect: 'manual',
      };
      if (req.body !== undefined) init.body = req.body;
      response =
        targetUrl.protocol === 'https:'
          ? await tcpProxy.httpsViaConnectProxy(
              targetUrl,
              upstream,
              init,
              req.signal,
              req.maxResponseBytes
            )
          : await tcpProxy.httpViaProxy(
              targetUrl,
              upstream,
              init,
              req.signal,
              req.maxResponseBytes
            );
    } else {
      const init: RequestInit = {
        method: req.method,
        headers: req.headers,
        signal: req.signal,
        redirect: 'manual',
      };
      if (req.body !== undefined) init.body = req.body;
      response = await upstreamFetch(nodeFetch, req.url, init, {
        allowLocalhost: isDev,
        allowPrivateIPs,
      });
    }
    return {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      text: () => response.text(),
      arrayBuffer: () => response.arrayBuffer(),
      contentLengthHeader: response.headers.get('content-length'),
      body: response.body,
    };
  };
}

/**
 * Build a /api/proxy handler with the platform's TCP-proxy adapter injected.
 * The Cloudflare entry passes the `tcp-proxy` adapter (uses `cloudflare:sockets`);
 * the Node entry passes the `tcp-proxy-node` adapter (uses `node:net`/`node:tls`)
 * along with `nodeFetch`, the DNS-pinned SSRF-guarded fetch that Workers don't need.
 */
export function createProxyHandler(
  tcpProxy: TcpProxyAdapter,
  nodeFetch?: NodeGuardedFetch,
  maxBodyBytes = DEFAULT_MAX_JSON_BODY_BYTES,
  maxResponseBytes = MAX_RESPONSE_SIZE
) {
  return async function proxyHandler(c: Context<{ Bindings: Env }>) {
    // Use the same gate as auth (worker/app.ts). ENVIRONMENT='development'
    // alone MUST NOT relax allowLocalhost — a preview deploy that inherits
    // the env var would otherwise become an open SSRF to internal hosts.
    const isDev = isLocalDevBypass(c.env);

    const parsed = await parseJsonBody(c.req.raw, ProxyRequestBodySchema, {
      maxBytes: maxBodyBytes,
    });
    if (!parsed.ok) {
      if (parsed.status === 413 && maxBodyBytes < DEFAULT_MAX_JSON_BODY_BYTES) {
        return c.json(
          {
            error:
              `Request too large for the hosted proxy (limit ${maxBodyBytes / MIB} MB). ` +
              'Send it from the Restura desktop app, the CLI or a self-hosted server.',
          },
          413
        );
      }
      return c.json({ error: parsed.error }, parsed.status);
    }
    const body: ProxyRequestBody = parsed.value;

    if (containsAuthHandle(body.auth)) {
      return c.json(
        {
          error: 'Secret handles are desktop-only — open this request in the Restura desktop app.',
        },
        400
      );
    }

    // The sign-at-wire resolver throws on an unresolved vault reference, which
    // surfaced as a 500. It is the caller's request that cannot run here.
    if (containsExternalSecretRef(body.auth)) {
      return c.json(
        {
          error:
            'External vault secrets (AWS, Google Cloud, Azure) are resolved only by the ' +
            'Restura desktop app or the CLI — use an inline value on the web.',
        },
        400
      );
    }

    // Desktop-only TLS knobs are inert on Cloudflare Workers (no per-request
    // control over the TLS handshake). Reject early so the renderer can
    // surface a clear "open in desktop app" message instead of silently
    // dropping the setting. Mirrors the existing pattern for client certs.
    if (
      body.serverCipherOrder !== undefined ||
      body.minTlsVersion !== undefined ||
      (body.cipherSuites !== undefined && body.cipherSuites !== '')
    ) {
      return c.json(
        {
          error:
            'TLS cipher / protocol controls are desktop-only — open this request in the Restura desktop app.',
        },
        400
      );
    }

    // Only the direct fetch() path is limited by the runtime; the upstream-proxy
    // path writes the request line itself over a raw socket.
    let method = body.method;
    if (!body.upstreamProxy) {
      const runtimeMethod = resolveRuntimeMethod(body.method);
      if (!runtimeMethod.ok) return c.json({ error: runtimeMethod.error }, 400);
      method = runtimeMethod.method;
    }

    // Self-hosted enterprises with internal upstreams can opt into private-IP
    // access via ALLOW_PRIVATE_IPS=true. Distinct from `isDev` so that production
    // self-hosted deployments don't accidentally also relax other dev guards.
    const allowPrivateIPs = readAllowPrivateIPs(c.env);
    const fetcher = buildFetcher(isDev, body.upstreamProxy, tcpProxy, allowPrivateIPs, nodeFetch);

    const streaming = isStreamingRequest(body);
    // The upstream-proxy twins read the response to EOF before returning, so
    // a stream would show nothing until the timeout. Refuse it explicitly.
    if (streaming && body.upstreamProxy) {
      return c.json(
        {
          error:
            'Streaming responses (Server-Sent Events, NDJSON, streaming mode) cannot be sent ' +
            'through an upstream proxy on the web / self-hosted server. Remove the upstream ' +
            'proxy for this request or turn off streaming.',
        },
        400
      );
    }

    if (streaming) {
      const streamingResult = await executeHttpProxyStreaming(
        {
          method,
          url: body.url,
          headers: body.headers,
          params: body.params,
          bodyType: body.bodyType,
          data: body.data,
          formData: body.formData,
          timeout: body.timeout,
          auth: body.auth,
          ...(body.redirectPolicy !== undefined && { redirectPolicy: body.redirectPolicy }),
          ...(body.encodeUrl !== undefined && { encodeUrl: body.encodeUrl }),
        },
        fetcher,
        { allowLocalhost: isDev, allowPrivateIPs, signal: c.req.raw.signal }
      );

      if (!streamingResult.ok) {
        return c.json(streamingResult.payload, streamingResult.status as 400 | 502 | 504);
      }

      // Forward sanitised upstream headers to the renderer, minus the ones the
      // browser would act on against the Restura origin (STREAM_FORWARD_DENY:
      // Set-Cookie, Clear-Site-Data, HSTS, Location, WWW-Authenticate, …).
      // Withheld headers and cookies travel in side channels instead, and any
      // upstream-sent `x-restura-*` header is dropped so it can't forge them.
      const upstream = streamingResult.response;
      const { forward, withheld } = splitStreamForwardHeaders(upstream.headers);
      // fetch() already decoded the body, so the upstream content-encoding /
      // content-length describe bytes the renderer never sees. Drop them like
      // the buffered path and Electron do instead of restoring them.
      for (const k of Object.keys(withheld)) {
        const lower = k.toLowerCase();
        if (lower === 'content-encoding' || lower === 'content-length') delete withheld[k];
      }
      for (const [k, v] of Object.entries(forward)) {
        if (k.toLowerCase().startsWith(PROXY_STREAM_SIDE_CHANNEL_PREFIX)) continue;
        c.header(k, v);
      }
      c.header(PROXY_STREAM_MARKER_HEADER, '1');
      c.header(PROXY_MAX_RESPONSE_HEADER, String(maxResponseBytes));
      if (Object.keys(withheld).length > 0) {
        c.header(PROXY_UPSTREAM_HEADERS_HEADER, encodeHeaderSideChannel(withheld));
      }
      let omittedCookies = 0;
      let cookieBytes = 0;
      const streamCookies = upstream.setCookies;
      if (streamCookies && streamCookies.length > 0) {
        const { value, omitted } = buildSetCookieSideChannel(streamCookies);
        c.header(SET_COOKIE_SIDE_CHANNEL_HEADER, value);
        omittedCookies += omitted;
        cookieBytes = value.length;
      }
      // A followed redirect chain: the final URL and each hop's cookies, so the
      // renderer's jar stores them against the URL that set them. Shares the
      // Set-Cookie channel's budget (never below 1KB) to keep the header block
      // well under Node's 16KB limit.
      const hops = buildCookieHopsSideChannel(
        {
          ...(upstream.finalUrl !== undefined ? { finalUrl: upstream.finalUrl } : {}),
          ...(upstream.cookieHops ? { cookieHops: upstream.cookieHops } : {}),
        },
        Math.max(1024, SET_COOKIE_SIDE_CHANNEL_MAX_BYTES - cookieBytes)
      );
      if (hops.value !== undefined) c.header(COOKIE_HOPS_SIDE_CHANNEL_HEADER, hops.value);
      omittedCookies += hops.omitted;
      if (omittedCookies > 0) c.header(SET_COOKIE_OMITTED_HEADER, String(omittedCookies));
      // The real status always rides the side channel; statuses the browser
      // would handle itself (3xx follow, 401/407 prompt) go out as 200.
      c.header(PROXY_UPSTREAM_STATUS_HEADER, String(upstream.status));
      if (upstream.statusText) {
        c.header(PROXY_UPSTREAM_STATUS_TEXT_HEADER, encodeURIComponent(upstream.statusText));
      }
      const wireStatus = isBrowserActionableStatus(upstream.status) ? 200 : upstream.status;
      c.status(wireStatus as StatusCode);

      // Null-body statuses: the Response constructor rejects any body (even an
      // empty stream), so reply with the status and headers only.
      if (wireStatus === 204 || wireStatus === 205) {
        await upstream.body.cancel().catch(() => {});
        return c.body(null);
      }

      // Pipe upstream body through Hono's streaming helper. Hono's stream() takes
      // care of stream lifecycle (close, abort propagation) for us.
      const upstreamBody = streamingResult.response.body;
      return stream(c, async (s) => {
        await s.pipe(upstreamBody);
      });
    }

    const result = await executeHttpProxy(
      {
        method,
        url: body.url,
        headers: body.headers,
        params: body.params,
        bodyType: body.bodyType,
        data: body.data,
        formData: body.formData,
        timeout: body.timeout,
        auth: body.auth,
        ...(body.redirectPolicy !== undefined && { redirectPolicy: body.redirectPolicy }),
        ...(body.encodeUrl !== undefined && { encodeUrl: body.encodeUrl }),
      },
      fetcher,
      { allowLocalhost: isDev, allowPrivateIPs, signal: c.req.raw.signal, maxResponseBytes }
    );

    if (!result.ok) {
      return c.json(result.payload, result.status as 400 | 413 | 500 | 502 | 504);
    }
    // Preserve the worker's historical response shape: `data` instead of `body`.
    // Renderer (`requestExecutor.ts`) reads `proxyResponse.data`.
    return c.json({
      status: result.response.status,
      statusText: result.response.statusText,
      headers: result.response.headers,
      // Set-Cookie can't be folded (RFC 6265 §3) and browsers can't read it off
      // this response anyway (forbidden response header) — ship the list in the body.
      ...(result.response.setCookies ? { setCookies: result.response.setCookies } : {}),
      // Per-hop cookies of a followed redirect, so the jar stores each against
      // the URL that set it.
      ...(result.response.finalUrl ? { finalUrl: result.response.finalUrl } : {}),
      ...(result.response.cookieHops ? { cookieHops: result.response.cookieHops } : {}),
      data: result.response.body,
      size: result.response.size,
      ...(result.response.bodyEncoding ? { bodyEncoding: result.response.bodyEncoding } : {}),
      ...(result.response.timings ? { timings: result.response.timings } : {}),
    });
  };
}
