import {
  Client,
  ProtocolError,
  SSEClientTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type { JsonRpcError } from '@shared/protocol/mcp-proxy';
import type { McpRunReplyInput } from '@shared/protocol/mcp-run';
import { Agent, type Dispatcher, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { version } from '../../package.json';
import { TransportFailureError } from './executors/failure.js';
import {
  configuredProxyEnvironment,
  createPinnedLookup,
  isNoProxyDestination,
  resolvePinnedMcpAddress,
} from './pinnedMcpFetch.js';
import { guardedDefaultDispatcher, type TlsOptions, tlsConnectOptions } from './undiciFetcher.js';

/**
 * One MCP session for `restura run` (#901), on the official SDK client: it
 * owns the initialize → notifications/initialized handshake, the
 * `Mcp-Session-Id`, SSE-framed replies and the legacy http-sse transport, so
 * the executor only sends the saved operation. The runner pools one session
 * per server for the whole run and closes them at the end.
 */
export interface CliMcpSession {
  request(
    method: string,
    params: unknown,
    options: { timeoutMs: number; signal?: AbortSignal }
  ): Promise<McpRunReplyInput>;
  close(): Promise<void>;
}

export interface CliMcpSessionOptions {
  url: string;
  transport: 'streamable-http' | 'http-sse';
  /** Already sanitised by `validateMcpSpec`. */
  headers: Record<string, string>;
  allowLocalhost: boolean;
  /** `--allow-private-ips`: RFC 1918 / CGNAT / link-local targets (loopback still needs `allowLocalhost`). */
  allowPrivateIps?: boolean;
  timeoutMs: number;
  /**
   * Run-level dispatcher. Used only when an explicit `proxy` is set (the proxy
   * dials the origin, so the connection cannot be pinned); otherwise the
   * session builds its own DNS-pinned agent from `tls`.
   */
  dispatcher?: Dispatcher;
  /** TLS options applied to the DNS-pinned direct connection. */
  tls?: TlsOptions;
  /** Explicit `--proxy`: connections go via `dispatcher`, pre-flight guard only. */
  proxy?: string;
  /** Test seam: remap the validated IP actually dialled. Never set in production. */
  dialAddress?: (validatedIp: string) => string;
  signal?: AbortSignal;
}

// Raw results: the test script asserts on exactly what the server sent.
const ANY_RESULT = z.unknown();
// The SDK sets these itself; a second copy would only conflict.
const SDK_OWNED_HEADERS = new Set(['content-type', 'accept']);

/**
 * Cap on bytes read from any one MCP response (a JSON reply, or the whole of
 * an SSE stream). Same ceiling as the desktop HTTP body limit.
 */
export const MAX_MCP_RESPONSE_BYTES = 50 * 1024 * 1024;

/** Ceiling on waiting for the session-terminating DELETE when a session closes. */
const MAX_TERMINATE_SESSION_MS = 5_000;

function byteCap(maxBytes: number): TransformStream<Uint8Array, Uint8Array> {
  let total = 0;
  return new TransformStream({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        controller.error(new Error(`MCP response exceeds ${maxBytes} byte cap`));
        return;
      }
      controller.enqueue(chunk);
    },
  });
}

export type GuardedMcpFetch = typeof globalThis.fetch & {
  /** Closes the pinned agents; `force` destroys them, cutting open streams. */
  dispose(force?: boolean): Promise<void>;
  /** True once a call got no response at all (see `TransportFailureError`). */
  sawTransportFailure(): boolean;
};

/**
 * Every URL the SDK touches (incl. the POST endpoint a legacy SSE server
 * announces, and the terminating DELETE) passes the CLI's DNS pre-flight SSRF
 * guard (`resolvePinnedMcpAddress`: literal + every resolved record checked).
 * Redirects are refused without following `Location`, and response bodies
 * are bounded.
 */
export function createGuardedMcpFetch(
  options: Pick<
    CliMcpSessionOptions,
    'allowLocalhost' | 'allowPrivateIps' | 'dispatcher' | 'tls' | 'proxy' | 'dialAddress'
  >,
  maxBytes = MAX_MCP_RESPONSE_BYTES
): GuardedMcpFetch {
  const agents = new Map<string, Agent>();
  let disposed = false;
  let transportFailed = false;
  // One pinned agent per validated (host, ip); a rebinding host gets a new
  // agent, never a reused connection to the previous address.
  const agentFor = (host: string, ip: string): Agent => {
    const key = `${host}|${ip}`;
    let agent = agents.get(key);
    if (!agent) {
      agent = new Agent({
        connect: {
          ...tlsConnectOptions(options.tls),
          lookup: createPinnedLookup(host, options.dialAddress ? options.dialAddress(ip) : ip),
        } as Agent.Options['connect'],
      });
      agents.set(key, agent);
    }
    return agent;
  };
  const guarded = (async (input, init) => {
    if (disposed) throw new DOMException('MCP session disposed', 'AbortError');
    const rawUrl = typeof input === 'string' || input instanceof URL ? input.toString() : input.url;
    let address: Awaited<ReturnType<typeof resolvePinnedMcpAddress>>;
    try {
      address = await resolvePinnedMcpAddress(
        rawUrl,
        options.allowLocalhost,
        options.allowPrivateIps === true
      );
    } catch (err) {
      // A DNS failure is "no answer" (as on the HTTP path); a guard rejection is not.
      if (!isDnsLookupFailure(err)) throw err;
      transportFailed = true;
      throw new TransportFailureError(err);
    }
    // Behind a proxy (explicit --proxy, or HTTP(S)_PROXY with no custom
    // dispatcher) the proxy resolves the origin, so pinning is impossible and
    // only the pre-flight check above applies. Otherwise dial ONLY the
    // validated IP (no second DNS lookup), keeping the hostname for SNI/Host.
    const viaProxy =
      Boolean(options.proxy) ||
      (!options.dispatcher &&
        Boolean(configuredProxyEnvironment()) &&
        !isNoProxyDestination(rawUrl));
    // The env-proxy branch uses the guarded default dispatcher, not undici's
    // global one: undici still routes some destinations direct (an http://
    // URL with only HTTPS_PROXY set, NO_PROXY entries it parses differently
    // from `isNoProxyDestination`), and those direct dials must re-check
    // every resolved address instead of trusting the pre-flight lookup.
    const dispatcher = viaProxy
      ? (options.dispatcher ??
        guardedDefaultDispatcher(options.allowLocalhost, options.allowPrivateIps === true))
      : agentFor(address.host, address.ip);
    let response: Awaited<ReturnType<typeof undiciFetch>>;
    try {
      response = await undiciFetch(rawUrl, {
        ...(init as Parameters<typeof undiciFetch>[1]),
        ...(dispatcher ? { dispatcher } : {}),
        redirect: 'manual',
      });
    } catch (err) {
      // No response at all (refused / reset / TLS): tagged so the executor can
      // report a transport failure. Aborts stay as they are — the SDK's own
      // timeout and close paths recognise them by name.
      if (err instanceof Error && err.name === 'AbortError') throw err;
      transportFailed = true;
      throw new TransportFailureError(err);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error(
        `MCP server redirected (HTTP ${response.status}); redirects are not followed`
      );
    }
    const declared = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      throw new Error(`MCP response exceeds ${maxBytes} byte cap`);
    }
    if (!response.body) return response as unknown as Response;
    return new Response(
      (response.body as unknown as ReadableStream<Uint8Array>).pipeThrough(byteCap(maxBytes)),
      {
        status: response.status,
        statusText: response.statusText,
        headers: Object.fromEntries(response.headers),
      }
    );
  }) as typeof globalThis.fetch;
  return Object.assign(guarded, {
    sawTransportFailure: () => transportFailed,
    async dispose(force = false) {
      disposed = true;
      const open = [...agents.values()];
      agents.clear();
      await Promise.allSettled(open.map((a) => (force ? a.destroy() : a.close())));
    },
  });
}

function isDnsLookupFailure(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).syscall === 'getaddrinfo';
}

function toJsonRpcError(err: ProtocolError): JsonRpcError {
  return {
    code: err.code,
    message: err.message.replace(/^MCP error -?\d+:\s*/, ''),
    ...(err.data !== undefined ? { data: err.data } : {}),
  };
}

/**
 * `client.connect` under one deadline. The SDK's `timeout` covers only the
 * initialize request; `transport.start()` runs before it with none, and the
 * legacy SSE transport's start waits for the server's `endpoint` event. A
 * server that opens the stream and never sends it would hang the run past
 * `--timeout`, so the whole connect is raced against the deadline and the
 * run's cancel signal (the caller closes the client on failure).
 */
export async function connectWithinDeadline(
  client: Client,
  transport: SSEClientTransport | StreamableHTTPClientTransport,
  timeoutMs: number,
  signal: AbortSignal | undefined
): Promise<void> {
  const connecting = client.connect(transport, {
    timeout: timeoutMs,
    ...(signal ? { signal } : {}),
  });
  // The race below reports the outcome; a late rejection (after the deadline
  // closed the client) must not surface as an unhandled rejection.
  connecting.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<never>((_, reject) => {
    if (timeoutMs > 0) {
      timer = setTimeout(
        () => reject(new Error(`MCP connect timed out after ${timeoutMs}ms`)),
        timeoutMs
      );
    }
    if (signal) {
      onAbort = () => reject(new DOMException('MCP connect cancelled', 'AbortError'));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  try {
    await Promise.race([connecting, stop]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

export async function openCliMcpSession(options: CliMcpSessionOptions): Promise<CliMcpSession> {
  const headers = Object.fromEntries(
    Object.entries(options.headers).filter(([k]) => !SDK_OWNED_HEADERS.has(k.toLowerCase()))
  );
  const guardedFetch = createGuardedMcpFetch(options);
  const transportOptions = { fetch: guardedFetch, requestInit: { headers } };
  // SSEClientTransport is deprecated upstream but is the only way to reach
  // legacy HTTP+SSE servers; the SDK says clients should keep both.
  const transport =
    options.transport === 'http-sse'
      ? new SSEClientTransport(new URL(options.url), transportOptions)
      : new StreamableHTTPClientTransport(new URL(options.url), transportOptions);
  const client = new Client(
    { name: 'restura-cli', version },
    { capabilities: {}, versionNegotiation: { mode: 'auto' } }
  );
  try {
    await connectWithinDeadline(client, transport, options.timeoutMs, options.signal);
  } catch (err) {
    await client.close().catch(() => {});
    // A connect that timed out can leave a silent event stream open, which a
    // graceful agent close would wait on forever: destroy instead.
    await guardedFetch.dispose(true);
    // The legacy SSE transport reports a failed connect as its own SseError,
    // dropping the fetch error; the guarded fetch saw it, so keep the tag.
    throw guardedFetch.sawTransportFailure() && !(err instanceof TransportFailureError)
      ? new TransportFailureError(err)
      : err;
  }

  return {
    async request(method, params, { timeoutMs, signal }) {
      // The SDK already ran initialize during connect; report its outcome
      // instead of sending a second (spec-violating) initialize.
      if (method === 'initialize') {
        return {
          result: {
            protocolVersion: client.getNegotiatedProtocolVersion(),
            capabilities: client.getServerCapabilities(),
            serverInfo: client.getServerVersion(),
          },
        };
      }
      try {
        const result = await client.request(
          { method, ...(params !== undefined ? { params } : {}) } as Parameters<
            Client['request']
          >[0],
          ANY_RESULT,
          { timeout: timeoutMs, ...(signal ? { signal } : {}) }
        );
        return { result };
      } catch (err) {
        // A JSON-RPC error the server sent is an outcome scripts can assert
        // on; anything else (timeout, HTTP, transport) is a failure.
        if (err instanceof ProtocolError) return { error: toJsonRpcError(err) };
        throw err;
      }
    },
    async close() {
      if (transport instanceof StreamableHTTPClientTransport) {
        // A server that accepts the DELETE and never answers must not hold
        // the end of the run: give it a short deadline, then force-close.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const terminated = await Promise.race([
          transport.terminateSession().then(
            () => true,
            () => true
          ),
          new Promise<false>((resolve) => {
            timer = setTimeout(
              () => resolve(false),
              options.timeoutMs > 0
                ? Math.min(options.timeoutMs, MAX_TERMINATE_SESSION_MS)
                : MAX_TERMINATE_SESSION_MS
            );
            timer.unref?.();
          }),
        ]);
        clearTimeout(timer);
        if (!terminated) await guardedFetch.dispose(true);
      }
      await client.close().catch(() => {});
      await guardedFetch.dispose();
    },
  };
}

/**
 * Run-scoped session pool keyed by resolved server identity. Concurrent
 * callers for the same key share one in-flight connect; a failed connect is
 * evicted so a later item can retry.
 */
export class CliMcpSessionPool {
  private readonly sessions = new Map<string, Promise<CliMcpSession>>();

  get(key: string, open: () => Promise<CliMcpSession>): Promise<CliMcpSession> {
    const existing = this.sessions.get(key);
    if (existing) return existing;
    const pending = open();
    this.sessions.set(key, pending);
    pending.catch(() => {
      if (this.sessions.get(key) === pending) this.sessions.delete(key);
    });
    return pending;
  }

  /**
   * Drop (and close) a session after a transport-level failure so a retry or
   * a later item reconnects instead of reusing a broken session.
   */
  evict(key: string): void {
    const pending = this.sessions.get(key);
    if (!pending) return;
    this.sessions.delete(key);
    void pending.then((s) => s.close()).catch(() => {});
  }

  async dispose(): Promise<void> {
    const pending = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(pending.map(async (p) => (await p).close()));
  }
}
