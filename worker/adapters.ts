/**
 * Backend-agnostic adapters for the two Worker features that aren't pure fetch:
 * upstream HTTP/HTTPS proxying through a CONNECT tunnel, and native WebSocket
 * termination. The Cloudflare and Node entries each supply their own
 * implementation; everything else in the Hono app reuses the same code.
 */
import type { MiddlewareHandler } from 'hono';
import type { Env } from './env';
import type { NodeDnsGuardOptions } from './shared/dns-guard-node';
import type { UpstreamProxy } from './shared/tcp-proxy';

/** Hono env both the Cloudflare Worker and the Node entry bind. */
export type WorkerHonoEnv = { Bindings: Env };

/**
 * `maxResponseBytes` is the size limit the twin reads and decodes up to. The
 * Cloudflare twin always stops at `MAX_RESPONSE_SIZE`, the only limit it runs with.
 */
export interface TcpProxyAdapter {
  httpsViaConnectProxy: (
    targetUrl: URL,
    proxy: UpstreamProxy,
    requestInit: RequestInit,
    signal: AbortSignal,
    maxResponseBytes?: number
  ) => Promise<Response>;
  httpViaProxy: (
    targetUrl: URL,
    proxy: UpstreamProxy,
    requestInit: RequestInit,
    signal: AbortSignal,
    maxResponseBytes?: number
  ) => Promise<Response>;
}

// `@hono/node-ws#upgradeWebSocket` returns a MiddlewareHandler; the Cloudflare
// WebSocketPair handler is shaped as a plain handler `(c) => Response`. Both
// are accepted by Hono's `app.get()` at registration time.
export type WebSocketHandler = MiddlewareHandler<WorkerHonoEnv>;

export interface NodeGuardedFetchOptions extends NodeDnsGuardOptions {
  /**
   * Negotiate HTTP/2 (ALPN). gRPC reflection is a bidi-streaming RPC that
   * Connect servers only accept over h2; Node's built-in fetch is HTTP/1.1.
   */
  http2?: boolean;
}

/**
 * The self-host Node upstream fetch: SSRF-checks the target AND pins the dial
 * to the validated address(es), so a DNS rebind between check and connect
 * cannot reach an internal host (`worker/shared/guarded-fetch-node.ts`).
 * Omitted on Cloudflare, whose runtime fetch refuses private targets itself;
 * handlers then use the global `fetch`.
 */
export type NodeGuardedFetch = (
  url: string,
  init: RequestInit,
  options: NodeGuardedFetchOptions
) => Promise<Response>;

/**
 * Opt-in share-link store (ADR 0047 phase 3). Holds opaque
 * `EncryptedEnvelopeV1` JSON plus this metadata; never a key, never an IP.
 */
export interface ShareMeta {
  /** Stored envelope size in bytes. */
  size: number;
  createdAt: string;
  expiresAt: string;
  /** Hex SHA-256 of the delete token; the token itself is never stored. */
  deleteTokenHash: string;
  /** Operator takedown: a blocked share is never served (410). */
  blocked?: boolean;
}

export interface ShareRecord {
  envelope: string;
  meta: ShareMeta;
}

export interface ShareStore {
  put(id: string, envelope: string, meta: ShareMeta): Promise<void>;
  get(id: string): Promise<ShareRecord | null>;
  delete(id: string): Promise<void>;
  /** Remove shares whose `expiresAt` is before `now`; resolves with the count. */
  sweepExpired?(now: number): Promise<number>;
}

export interface AppDeps {
  tcpProxy: TcpProxyAdapter;
  websocketHandler: WebSocketHandler;
  nodeFetch?: NodeGuardedFetch;
  /**
   * Self-host share store (FsShareStore, only when SHARE_ENABLED=true). On
   * Cloudflare it is omitted and built per request from `env.SHARE_BUCKET`.
   * Neither present → `/api/share` answers 501.
   */
  shareStore?: ShareStore;
  /**
   * Cap on the `/api/proxy` JSON envelope. Unset = `DEFAULT_MAX_JSON_BODY_BYTES`
   * (self-host). The Cloudflare entry passes `WORKER_MAX_PROXY_BODY_BYTES`:
   * parsing holds several copies of the body, and an isolate has 128 MB.
   */
  maxProxyBodyBytes?: number;
  /**
   * Largest upstream response `/api/proxy` buffers, and the limit it states on a
   * streamed one (`PROXY_MAX_RESPONSE_HEADER`). Unset = `MAX_RESPONSE_SIZE`,
   * which the Cloudflare entry keeps (an isolate has 128 MB). Self-host sets it
   * from `MAX_RESPONSE_MB`.
   */
  maxResponseBytes?: number;
}

/** Upstream fetch for a handler: the pinned Node fetch when injected, else the runtime's. */
export function upstreamFetch(
  nodeFetch: NodeGuardedFetch | undefined,
  url: string,
  init: RequestInit,
  options: NodeGuardedFetchOptions
): Promise<Response> {
  return nodeFetch ? nodeFetch(url, init, options) : fetch(url, init);
}
