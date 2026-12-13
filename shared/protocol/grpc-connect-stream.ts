/**
 * Connect-protocol streaming (#1099) — the schema-less JSON relay a backend
 * without a native gRPC transport uses for a streaming method.
 *
 * A Connect server stream runs over HTTP/1.1: the request is one enveloped
 * JSON message (`application/connect+json`, 5-byte envelope), the body then
 * ends, and the response is a sequence of envelopes closed by an end-stream
 * envelope (flag 0x02) that carries the RPC error, if any, and the trailers.
 *
 * Client and bidi streams run half-duplex (`messages`): every outbound
 * envelope goes in one body, which then ends (the half-close), and the
 * response is read as above. That is what a non-interactive run needs (all
 * messages are known up front). Connect servers accept a client stream over
 * HTTP/1.1 but answer a bidi stream only over HTTP/2 (505 otherwise), so the
 * caller's fetcher must negotiate h2 for bidi (the CLI's `h2UndiciFetcher`).
 *
 * Owns the same wire policy as the unary Connect proxy (`grpc-proxy.ts`):
 * SSRF validation, header sanitisation, reserved Connect headers, deadline
 * (`Connect-Timeout-Ms`), response size cap and status resolution. The result
 * is the same `headers → message* → end` event stream the gRPC-Web core emits,
 * except that a message carries its parsed JSON instead of base64 protobuf.
 */

import { readBoundedText } from './binary';
import { isValidGrpcMethodName, isValidGrpcServiceName } from './grpc-names';
import {
  CONNECT_RESERVED_REQUEST_HEADERS,
  grpcCodeFromConnect,
  parseConnectError,
} from './grpc-proxy';
import { encodeConnectEnvelope } from './grpc-reflection-proxy';
import type { GrpcWsseCredential } from './grpc-schema';
import { GrpcStatusCode, GrpcStatusCodeName } from './grpc-status';
import { statusDetailsFromConnectJson } from './grpc-status-details';
import { grpcMethodUrl } from './grpc-url';
import { GrpcWebFrameDecoder, GrpcWebFramingError } from './grpc-web-framing';
import { type GrpcWebEndEvent, readChunks } from './grpc-web-proxy';
import { sanitizeRequestHeaders, sanitizeResponseHeaders } from './header-policy';
import { MAX_RESPONSE_SIZE } from './http-proxy';
import type { Fetcher, FetcherResponse } from './types';
import { validateURL } from './url-validation';
import { wsseMetadata } from './wsse-header';

export interface ConnectStreamSpec {
  url: string;
  service: string;
  method: string;
  metadata?: Record<string, string>;
  /** The request message as JSON (sent as the single request envelope). */
  message?: unknown;
  /**
   * Client / bidi streaming: every outbound message, sent as one envelope each
   * in a single body that then ends (half-duplex). Takes precedence over
   * `message`; an empty list sends an empty stream.
   */
  messages?: readonly unknown[];
  /** Overall call deadline in ms. Omitted = 30s default; `0` = no deadline. */
  timeout?: number;
  /** Inline WSSE credentials: a fresh `x-wsse` header is built for this call (#1098). */
  wsse?: GrpcWsseCredential;
}

export type ConnectStreamEvent =
  | { type: 'headers'; headers: Record<string, string> }
  /** One response message, parsed from its JSON envelope. */
  | { type: 'message'; data: unknown }
  | GrpcWebEndEvent;

export type ConnectStreamResult =
  | { ok: false; status: 400; payload: { error: string } }
  | {
      ok: true;
      events: AsyncGenerator<ConnectStreamEvent, void, void>;
      /** Abort the upstream call; the stream ends with CANCELLED. */
      cancel: () => void;
    };

export interface ExecuteConnectStreamOptions {
  allowLocalhost: boolean;
  /** Self-hosted opt-in for RFC 1918 / link-local / CGNAT targets. */
  allowPrivateIPs?: boolean;
  /** Response body cap in bytes (default: the shared MAX_RESPONSE_SIZE). */
  maxResponseBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const FLAG_COMPRESSED = 0x01;
const FLAG_END_STREAM = 0x02;
const CONTENT_TYPE = 'application/connect+json';

function endEvent(
  code: number,
  message: string | undefined,
  trailers: Record<string, string>,
  size: number
): GrpcWebEndEvent {
  return {
    type: 'end',
    grpcStatus: code,
    grpcStatusText: GrpcStatusCodeName[code as GrpcStatusCode] ?? 'UNKNOWN',
    ...(message ? { grpcMessage: message } : {}),
    trailers,
    size,
  };
}

/** Connect end-stream metadata (`{ key: [values] }`) as a flat trailer map. */
function trailersFromMetadata(metadata: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return out;
  for (const [key, value] of Object.entries(metadata as Record<string, unknown>)) {
    const values = Array.isArray(value) ? value : [value];
    const strings = values.filter((v): v is string => typeof v === 'string');
    if (strings.length > 0) out[key.toLowerCase()] = strings.join(', ');
  }
  return out;
}

/** Status of a parsed end-stream envelope: OK without `error`, else its code. */
function endFromEndStream(json: unknown, size: number): GrpcWebEndEvent {
  const body = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
  const trailers = trailersFromMetadata(body.metadata);
  const error = body.error;
  if (error === undefined || error === null) {
    return endEvent(GrpcStatusCode.OK, undefined, trailers, size);
  }
  const err = typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const code = grpcCodeFromConnect(err.code) ?? GrpcStatusCode.UNKNOWN;
  const message =
    typeof err.message === 'string' && err.message
      ? err.message
      : typeof err.code === 'string'
        ? err.code
        : undefined;
  const end = endEvent(code, message, trailers, size);
  const details = statusDetailsFromConnectJson(err.details);
  if (details.length > 0) end.statusDetails = details;
  return end;
}

/** One Connect envelope per message, concatenated into one request body. */
function encodeEnvelopes(messages: readonly unknown[]): Uint8Array<ArrayBuffer> {
  if (messages.length === 1) return encodeConnectEnvelope(messages[0]);
  const parts = messages.map((m) => encodeConnectEnvelope(m));
  const out = new Uint8Array(new ArrayBuffer(parts.reduce((n, p) => n + p.byteLength, 0)));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function lowerCaseRecord(input: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) out[k.toLowerCase()] = v;
  return out;
}

/** Validate and prepare a Connect streaming call (server, or half-duplex client / bidi). See module doc. */
export function executeConnectServerStream(
  spec: ConnectStreamSpec,
  fetcher: Fetcher,
  options: ExecuteConnectStreamOptions
): ConnectStreamResult {
  const urlValidation = validateURL(spec.url, {
    allowPrivateIPs: options.allowPrivateIPs === true,
    allowLocalhost: options.allowLocalhost,
  });
  if (!urlValidation.valid) {
    return { ok: false, status: 400, payload: { error: `Invalid URL: ${urlValidation.error}` } };
  }
  if (!spec.service || !isValidGrpcServiceName(spec.service)) {
    return { ok: false, status: 400, payload: { error: 'Invalid service name format' } };
  }
  if (!spec.method || !isValidGrpcMethodName(spec.method)) {
    return { ok: false, status: 400, payload: { error: 'Invalid method name format' } };
  }

  // 0 = "No deadline": no timer and no Connect-Timeout-Ms header.
  const timeout = spec.timeout === 0 ? 0 : (spec.timeout ?? DEFAULT_TIMEOUT_MS);
  const maxBytes = options.maxResponseBytes ?? MAX_RESPONSE_SIZE;

  const userHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(sanitizeRequestHeaders(spec.metadata))) {
    if (!CONNECT_RESERVED_REQUEST_HEADERS.has(k.toLowerCase())) userHeaders[k] = v;
  }
  Object.assign(userHeaders, wsseMetadata(spec.wsse));
  const headers: Record<string, string> = {
    ...userHeaders,
    'Content-Type': CONTENT_TYPE,
    'Connect-Protocol-Version': '1',
    ...(timeout > 0 ? { 'Connect-Timeout-Ms': String(Math.ceil(timeout)) } : {}),
  };
  const body = encodeEnvelopes(spec.messages ?? [spec.message ?? {}]);
  const target = grpcMethodUrl(spec.url, spec.service, spec.method);

  const controller = new AbortController();
  let cancelled = false;
  let timedOut = false;

  async function* run(): AsyncGenerator<ConnectStreamEvent, void, void> {
    const timer =
      timeout > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeout)
        : undefined;
    let size = 0;
    let res: FetcherResponse | undefined;
    const abortEnd = (): GrpcWebEndEvent =>
      timedOut
        ? endEvent(GrpcStatusCode.DEADLINE_EXCEEDED, `Request timeout after ${timeout}ms`, {}, size)
        : endEvent(GrpcStatusCode.CANCELLED, 'Call cancelled', {}, size);
    const tooLarge = `Response too large (max ${maxBytes / 1024 / 1024}MB)`;
    try {
      try {
        res = await fetcher({
          url: target,
          method: 'POST',
          headers,
          body: body as BodyInit,
          signal: controller.signal,
        });
      } catch (err) {
        if (controller.signal.aborted) {
          yield abortEnd();
          return;
        }
        const message = err instanceof Error ? err.message : 'Proxy request failed';
        yield endEvent(GrpcStatusCode.UNAVAILABLE, `Proxy request failed: ${message}`, {}, 0);
        return;
      }

      const responseHeaders = lowerCaseRecord(sanitizeResponseHeaders(res.headers));
      yield { type: 'headers', headers: responseHeaders };
      const ct = (responseHeaders['content-type'] ?? '').toLowerCase();

      if (res.contentLengthHeader && Number(res.contentLengthHeader) > maxBytes) {
        yield endEvent(GrpcStatusCode.RESOURCE_EXHAUSTED, tooLarge, {}, 0);
        return;
      }
      if (res.status !== 200) {
        // An error before the stream started: a unary-style Connect error body,
        // or a proxy / gateway page mapped from its HTTP status.
        const read = await readBoundedText(res, maxBytes, ct);
        if (read === null) {
          yield endEvent(GrpcStatusCode.RESOURCE_EXHAUSTED, tooLarge, {}, 0);
          return;
        }
        const info = parseConnectError(res.status, read.text, ct);
        const end = endEvent(info.code, info.message, {}, read.bytes);
        if (info.details) end.statusDetails = info.details;
        yield end;
        return;
      }
      if (!ct.startsWith(CONTENT_TYPE)) {
        yield endEvent(
          GrpcStatusCode.UNKNOWN,
          `unsupported content type ${ct || '(none)'} — is this a Connect streaming endpoint?`,
          {},
          0
        );
        return;
      }

      const frames = new GrpcWebFrameDecoder(maxBytes);
      const decoder = new TextDecoder();
      for await (const chunk of readChunks(res, false)) {
        size += chunk.length;
        if (size > maxBytes) {
          yield endEvent(GrpcStatusCode.RESOURCE_EXHAUSTED, tooLarge, {}, size);
          return;
        }
        for (const f of frames.push(chunk)) {
          if (f.flags & FLAG_COMPRESSED) {
            yield endEvent(
              GrpcStatusCode.INTERNAL,
              'Server sent a compressed Connect message despite no accepted encoding',
              {},
              size
            );
            return;
          }
          let json: unknown;
          try {
            json = JSON.parse(decoder.decode(f.data));
          } catch {
            yield endEvent(
              GrpcStatusCode.INTERNAL,
              f.flags & FLAG_END_STREAM
                ? 'Connect end-stream message is not valid JSON'
                : 'Connect stream message is not valid JSON',
              {},
              size
            );
            return;
          }
          if (f.flags & FLAG_END_STREAM) {
            yield endFromEndStream(json, size);
            return;
          }
          yield { type: 'message', data: json };
        }
      }
      yield endEvent(
        GrpcStatusCode.INTERNAL,
        'Connect stream ended without an end-stream message',
        {},
        size
      );
    } catch (err) {
      if (controller.signal.aborted || cancelled) {
        yield abortEnd();
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      yield endEvent(
        err instanceof GrpcWebFramingError ? GrpcStatusCode.INTERNAL : GrpcStatusCode.UNAVAILABLE,
        message,
        {},
        size
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (res?.body && !res.body.locked) res.body.cancel().catch(() => {});
    }
  }

  return {
    ok: true,
    events: run(),
    cancel: () => {
      cancelled = true;
      controller.abort();
    },
  };
}
