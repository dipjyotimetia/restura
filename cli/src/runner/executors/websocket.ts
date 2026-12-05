import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { validateURL } from '@shared/protocol/url-validation';
import type { WebSocketRequest } from '@shared/types';
import type { WebSocket } from 'ws';
import type { LoadedRequest } from '../collectionLoader';
import { guardedLookup } from '../undiciFetcher';
import { resolveVarsDeep } from '../varResolver';
import type { ExecuteOptions, ExecuteOutcome, StreamEvent } from './types';
import { preflightRefusal, refusedOutcome } from './variable-guard';

/**
 * WebSocket executor. A saved WebSocket item (`LoadedRequest` of type
 * `websocket`) is routed here by the dispatcher: `{{vars}}` resolve in the URL,
 * handshake headers, subprotocols and the opening message, the string-level URL
 * guard runs first, and the handshake dials through the DNS-guarded lookup (the
 * same SSRF policy as SSE). The CLI holds the socket open for `wsDurationMs`
 * (or until `wsMaxMessages`) and returns the captured frames as `streamEvents`,
 * which test scripts and assertions read like SSE events.
 */
export interface WebSocketSpec {
  url: string;
  /** Headers attached to the upgrade request. */
  headers?: Record<string, string>;
  /** Optional first message to send once the socket opens (a Buffer is sent as a binary frame). */
  initialMessage?: string | Buffer;
  /** Subprotocols, if any. */
  protocols?: string[];
}

const DEFAULT_DURATION_MS = 5000;
/** How long a closing socket may wait for the peer's close frame before it is terminated. */
const CLOSE_GRACE_MS = 1000;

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
  const req = item.request as WebSocketRequest;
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
    const hex = body.replace(/\s+/g, '');
    if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) {
      return refusedOutcome('WebSocket opening message is not valid hex.');
    }
    initialMessage = Buffer.from(hex, 'hex');
  }

  try {
    return await executeWebSocket(
      {
        url: toWebSocketUrl(resolve(req.url ?? '')),
        headers,
        ...(protocols.length > 0 ? { protocols } : {}),
        ...(initialMessage !== undefined ? { initialMessage } : {}),
      },
      opts
    );
  } catch (err) {
    // `ws` throws synchronously for an unparseable URL or a non-ws scheme.
    return {
      status: 0,
      passed: false,
      durationMs: 0,
      bodyBytes: 0,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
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
    return {
      status: 400,
      passed: false,
      durationMs: 0,
      bodyBytes: 0,
      errorMessage: `Invalid URL: ${validation.error ?? 'unknown'}`,
    };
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

  const durationMs = opts.wsDurationMs ?? DEFAULT_DURATION_MS;
  const maxMessages = opts.wsMaxMessages;
  const start = Date.now();
  const events: StreamEvent[] = [];
  let bodyBytes = 0;
  let errorMessage: string | undefined;

  await new Promise<void>((resolve) => {
    const ws = new WebSocketCtor(spec.url, spec.protocols ?? [], {
      headers: spec.headers ?? {},
      handshakeTimeout: opts.timeoutMs,
      // Validate every address the handshake actually dials (the string-level
      // validateURL above cannot see what a name resolves to).
      lookup: guardedLookup(opts.allowLocalhost, 'Host', opts.allowPrivateIps === true) as never,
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
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // ignore
      }
      killTimer = setTimeout(terminate, CLOSE_GRACE_MS);
    }, durationMs);
    // A run-level cancel (Ctrl-C) ends the capture at once.
    const onRunAbort = terminate;
    if (opts.signal?.aborted) onRunAbort();
    else opts.signal?.addEventListener('abort', onRunAbort, { once: true });

    ws.on('open', () => {
      events.push({ event: 'open', data: '', timestamp: Date.now() });
      if (spec.initialMessage !== undefined) {
        ws.send(spec.initialMessage);
      }
    });
    ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const buf = Buffer.isBuffer(raw)
        ? raw
        : Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.from(raw as ArrayBuffer);
      bodyBytes += buf.byteLength;
      const text = isLikelyText(buf) ? buf.toString('utf-8') : buf.toString('base64');
      events.push({ event: 'message', data: text, timestamp: Date.now() });
      if (
        maxMessages !== undefined &&
        events.filter((e) => e.event === 'message').length >= maxMessages
      ) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    });
    ws.on('error', (err: Error) => {
      errorMessage = err.message;
    });
    ws.on('close', () => {
      events.push({ event: 'close', data: '', timestamp: Date.now() });
      clearTimeout(timer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onRunAbort);
      resolve();
    });
  });

  return {
    status: errorMessage ? 0 : 101, // 101 Switching Protocols on successful upgrade
    passed: errorMessage === undefined,
    durationMs: Date.now() - start,
    bodyBytes,
    streamEvents: events,
    ...(errorMessage ? { errorMessage } : {}),
  };
}

function isLikelyText(buf: Buffer): boolean {
  // Heuristic: if every byte is printable ASCII or common whitespace, treat as text.
  for (let i = 0; i < Math.min(buf.length, 256); i++) {
    const b = buf[i]!;
    if (b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126)) continue;
    if (b >= 128) continue; // allow UTF-8 high bytes
    return false;
  }
  return true;
}
