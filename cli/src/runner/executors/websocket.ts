import type { IncomingMessage } from 'node:http';
import { resolveAuthVariables } from '@shared/auth/resolve-variables';
import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { type EnvProxy, resolveNodeEnvProxy } from '@shared/protocol/env-proxy';
import { websocketUnsupportedAuthError } from '@shared/protocol/streaming-auth';
import { validateURL } from '@shared/protocol/url-validation';
import { parseHexBytes, WS_MAX_FRAME_BYTES } from '@shared/protocol/ws-frame';
import type { WebSocket } from 'ws';
import type { LoadedRequest } from '../collectionLoader';
import { explicitProxy, proxiedConnection } from '../envProxy';
import { guardedLookup, tlsConnectOptions } from '../undiciFetcher';
import { resolveVarsDeep } from '../varResolver';
import { applyAuthHeaders, oauth2TokenOptions, resolveOAuth2Token } from './auth';
import { materializeExternalSecretsInAuth } from './external-secret-materializer';
import { isGuardRefusal, thrownOutcome } from './failure';
import type { ExecuteOptions, ExecuteOutcome, StreamEvent } from './types';
import { preflightRefusal, refusedOutcome } from './variable-guard';

/**
 * WebSocket executor. A saved WebSocket item (`LoadedRequest` of type
 * `websocket`) is routed here by the dispatcher: `{{vars}}` resolve in the URL,
 * handshake headers, subprotocols and the opening message, the string-level URL
 * guard runs first, and the handshake dials through the DNS-guarded lookup (the
 * same SSRF policy as SSE). The CLI holds the socket open for `wsDurationMs`
 * (or until `wsMaxMessages`) and returns the captured frames as `streamEvents`,
 * which test scripts and assertions read like SSE events. The item's effective
 * auth (#894) becomes handshake headers (an API key in the query goes on the
 * URL), as in the app; sign-at-wire auth is refused.
 */
export interface WebSocketSpec {
  url: string;
  /** Headers attached to the upgrade request. */
  headers?: Record<string, string>;
  /** Optional first message to send once the socket opens (a Buffer is sent as a binary frame). */
  initialMessage?: string | Buffer;
  /** Subprotocols, if any. */
  protocols?: string[];
  /** The saved `options.perMessageDeflate`; `false` turns the compression offer off (as desktop). */
  perMessageDeflate?: boolean;
}

const DEFAULT_DURATION_MS = 5000;
/** How long a closing socket may wait for the peer's close frame before it is terminated. */
const CLOSE_GRACE_MS = 1000;

/** `ws`'s error for an HTTP answer to the upgrade request that is not a 101. */
const UNEXPECTED_RESPONSE_RE = /^Unexpected server response: (\d{3})\b/;

/**
 * The proxy for this socket: `--proxy`, else the `HTTP(S)_PROXY` env vars. `ws`
 * has no proxy support, so the handshake runs in a CONNECT tunnel we open.
 */
function socketProxy(url: URL, opts: ExecuteOptions): EnvProxy | undefined {
  return opts.proxy ? explicitProxy(opts.proxy) : resolveNodeEnvProxy(url, process.env);
}

/** Run a saved WebSocket item: resolve its variables, then drive `executeWebSocket`. */
export async function executeWebSocketItem(
  item: LoadedRequest,
  opts: ExecuteOptions
): Promise<ExecuteOutcome> {
  if (item.type !== 'websocket') {
    return refusedOutcome(`WebSocket executor received non-websocket request: ${item.type}`);
  }
  const refused = preflightRefusal(item, opts.vars);
  if (refused) return refused;
  const req = item.request;
  const resolve = (text: string) => resolveVarsDeep(text, opts.vars);

  const headers: Record<string, string> = {};
  for (const h of req.headers ?? []) {
    const key = h.enabled ? resolve(h.key) : '';
    if (key) headers[key] = resolve(h.value);
  }
  const protocols = (req.protocols ?? []).map(resolve).filter(Boolean);
  const draft = req.message;
  const body = draft?.body ? resolve(draft.body) : undefined;
  let initialMessage: string | Buffer | undefined = body;
  if (body !== undefined && draft?.format === 'hex') {
    // The app's composer parser: 0x-prefixed tokens, whole bytes per token.
    try {
      initialMessage = Buffer.from(parseHexBytes(body));
    } catch (err) {
      return refusedOutcome(
        `WebSocket opening message is not valid hex: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // Every app backend refuses an outgoing frame over 1 MiB; fail it here too
  // rather than send what the app would not.
  const openingBytes =
    initialMessage === undefined
      ? 0
      : typeof initialMessage === 'string'
        ? Buffer.byteLength(initialMessage, 'utf8')
        : initialMessage.byteLength;
  if (openingBytes > WS_MAX_FRAME_BYTES) {
    return refusedOutcome(
      `WebSocket opening message is ${openingBytes} bytes; the limit is ${WS_MAX_FRAME_BYTES} (1 MiB), as in the app`
    );
  }

  try {
    const unsupported = websocketUnsupportedAuthError(req.auth);
    if (unsupported) return refusedOutcome(unsupported);
    const auth = await resolveOAuth2Token(
      await materializeExternalSecretsInAuth(
        req.auth ? resolveAuthVariables(req.auth, resolve) : req.auth,
        opts.externalSecretResolver
      ),
      oauth2TokenOptions(opts)
    );
    const params: Record<string, string> = {};
    applyAuthHeaders(auth, headers, params);
    return await executeWebSocket(
      {
        url: withQueryParams(toWebSocketUrl(resolve(req.url ?? '')), params),
        headers,
        ...(protocols.length > 0 ? { protocols } : {}),
        ...(initialMessage !== undefined ? { initialMessage } : {}),
        ...(req.options?.perMessageDeflate === false ? { perMessageDeflate: false } : {}),
      },
      opts
    );
  } catch (err) {
    // `ws` throws synchronously for an unparseable URL or a non-ws scheme. A
    // secret refusal or an OAuth token transport failure keeps its class, as
    // on the other executors, so `--retry` treats it the same way.
    return thrownOutcome(err, 0);
  }
}

/** Set auth query params (an API key `in: query`), replacing same-named ones. */
function withQueryParams(url: string, params: Record<string, string>): string {
  const entries = Object.entries(params);
  if (entries.length === 0) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url; // executeWebSocket's URL validation gives the refusal
  }
  for (const [key, value] of entries) parsed.searchParams.set(key, value);
  return parsed.toString();
}

/** A scheme-less URL gets the send default, then `http(s)` maps to `ws(s)` (as the app's connection does). */
function toWebSocketUrl(url: string): string {
  return withDefaultScheme(url).replace(/^http(s?):\/\//i, 'ws$1://');
}

export async function executeWebSocket(
  spec: WebSocketSpec,
  opts: ExecuteOptions
): Promise<ExecuteOutcome> {
  const validation = validateURL(spec.url.replace(/^ws/, 'http'), {
    allowPrivateIPs: opts.allowPrivateIps === true,
    allowLocalhost: opts.allowLocalhost,
  });
  if (!validation.valid) {
    // A deterministic refusal (as on SSE): never retried, even under `--retry-on 4xx`.
    return { ...refusedOutcome(`Invalid URL: ${validation.error ?? 'unknown'}`), status: 400 };
  }

  // Dynamic import keeps `ws` out of the bundle for users who never run a
  // WebSocket — and lets us produce a clear error if the dep is missing.
  let WebSocketCtor: typeof WebSocket;
  try {
    const mod = await import('ws');
    WebSocketCtor = mod.WebSocket;
  } catch {
    return {
      status: 0,
      passed: false,
      durationMs: 0,
      bodyBytes: 0,
      errorMessage: 'WebSocket support requires the `ws` package. Install it as a CLI dependency.',
    };
  }

  const target = new URL(spec.url);
  let proxy: EnvProxy | undefined;
  try {
    proxy = socketProxy(target, opts);
  } catch (err) {
    return refusedOutcome(err instanceof Error ? err.message : String(err));
  }
  const tlsOptions = tlsConnectOptions(opts.tls);

  const durationMs = opts.wsDurationMs ?? DEFAULT_DURATION_MS;
  const maxMessages = opts.wsMaxMessages;
  const start = Date.now();
  const events: StreamEvent[] = [];
  let bodyBytes = 0;
  let errorMessage: string | undefined;
  let opened = false;
  // Headers of a non-101 answer to the upgrade (401, 403, 503 …). With them the
  // outcome is a server answer that test assertions decide, not "no answer".
  let rejectedHeaders: Record<string, string> | undefined;

  await new Promise<void>((resolve) => {
    const ws = new WebSocketCtor(spec.url, spec.protocols ?? [], {
      // --insecure / --ca / --client-cert / --client-key, as the other executors.
      ...tlsOptions,
      headers: spec.headers ?? {},
      handshakeTimeout: opts.timeoutMs,
      perMessageDeflate: spec.perMessageDeflate ?? true,
      // Same per-frame cap as the desktop handler and the relays: a bigger
      // frame is refused before it is buffered and the socket closes 1009.
      maxPayload: WS_MAX_FRAME_BYTES,
      // Validate every address the handshake actually dials (the string-level
      // validateURL above cannot see what a name resolves to).
      lookup: guardedLookup(opts.allowLocalhost, 'Host', opts.allowPrivateIps === true),
      // Through a proxy, the proxy resolves the target name.
      ...(proxy
        ? { createConnection: proxiedConnection(proxy, target, tlsOptions, opts.timeoutMs) }
        : {}),
    });
    // `ws.close()` waits up to 30 s for the peer's close frame; a server that
    // never answers would stall the run, so force the socket down after a
    // short grace period (and at once on a run-level cancel).
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const terminate = () => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    };
    // Every early stop (duration reached, message cap hit) goes through here,
    // so a peer that never acks the close is cut off after the grace period.
    let closing = false;
    const closeWithGrace = () => {
      if (closing) return;
      closing = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      killTimer = setTimeout(terminate, CLOSE_GRACE_MS);
    };
    const timer = setTimeout(closeWithGrace, durationMs);
    let messageCount = 0;
    // A run-level cancel (Ctrl-C) ends the capture at once.
    const onRunAbort = terminate;
    if (opts.signal?.aborted) onRunAbort();
    else opts.signal?.addEventListener('abort', onRunAbort, { once: true });

    ws.on('open', () => {
      opened = true;
      events.push({ event: 'open', data: '', timestamp: Date.now() });
      if (spec.initialMessage !== undefined) {
        ws.send(spec.initialMessage);
      }
    });
    ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      // Frames that arrive after the cap (before the peer's close frame) are
      // not recorded: `--ws-messages N` captures exactly N.
      if (maxMessages !== undefined && messageCount >= maxMessages) return;
      messageCount++;
      const buf = Buffer.isBuffer(raw)
        ? raw
        : Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.from(raw as ArrayBuffer);
      bodyBytes += buf.byteLength;
      // The frame's opcode decides, as in the app: binary is base64 (the
      // shared ws-binary-codec's encoding), text is UTF-8.
      const text = isBinary ? buf.toString('base64') : buf.toString('utf-8');
      events.push({ event: 'message', data: text, timestamp: Date.now() });
      if (maxMessages !== undefined && messageCount >= maxMessages) closeWithGrace();
    });
    // Listening here stops `ws` from aborting the handshake itself, so the
    // answer's headers can be kept; the socket is then torn down by hand and
    // the abort error that follows does not replace the status message.
    ws.on('unexpected-response', (_req: unknown, res: IncomingMessage) => {
      rejectedHeaders = flattenResponseHeaders(res.headers);
      errorMessage = `Unexpected server response: ${res.statusCode ?? 0}`;
      terminate();
    });
    ws.on('error', (err: Error) => {
      if (rejectedHeaders === undefined) errorMessage = err.message;
    });
    ws.on('close', () => {
      events.push({ event: 'close', data: '', timestamp: Date.now() });
      clearTimeout(timer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onRunAbort);
      resolve();
    });
  });

  // A handshake the server answered with a non-101 status keeps that status
  // (retry rules match it); a failure before any answer (refused, DNS, TLS,
  // handshake timeout) is a transport error, except the DNS guard's refusal.
  const answeredStatus = errorMessage ? UNEXPECTED_RESPONSE_RE.exec(errorMessage)?.[1] : undefined;
  const failedBeforeAnswer = errorMessage !== undefined && !opened && !answeredStatus;
  const guardRefused = failedBeforeAnswer && isGuardRefusal(errorMessage ?? '');
  return {
    // 101 Switching Protocols on successful upgrade
    status: answeredStatus ? Number(answeredStatus) : errorMessage ? 0 : 101,
    passed: errorMessage === undefined,
    durationMs: Date.now() - start,
    bodyBytes,
    streamEvents: events,
    ...(rejectedHeaders ? { responseHeaders: rejectedHeaders } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    ...(guardRefused ? { refused: true as const } : {}),
    ...(failedBeforeAnswer && !guardRefused ? { transportError: true as const } : {}),
  };
}

function flattenResponseHeaders(headers: IncomingMessage['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    out[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}
