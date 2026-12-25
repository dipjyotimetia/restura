import type { SecretValue } from '@shared/secrets/secret-ref';
import type { RequestEvidence } from '@/features/http/lib/requestEvidence';
import type { ConnectionLifecycle } from '@/lib/shared/connection-lifecycle';
import type { AuthConfig, Request, RequestType, Response, ScriptResult } from '@/types';

/**
 * Protocols the registry knows about. Superset of `RequestType` because
 * GraphQL re-uses the `HttpRequest` shape and WebSocket/Kafka are
 * connection-based (no per-request `Request` discriminator). The runtime
 * registry only uses this for diagnostics / metadata, so widening it here
 * doesn't pollute the narrower `Request` union used by stores and selectors.
 */
export type ProtocolTabType = RequestType | 'graphql' | 'websocket' | 'kafka' | 'mqtt' | 'socketio';

export interface ProtocolScriptResult {
  preRequest?: ScriptResult;
  test?: ScriptResult;
}

export interface RunContext {
  signal: AbortSignal;
  variables: Record<string, string>;
  /**
   * Opaque Secret references for variables whose plaintext must not reach the
   * renderer. Forwarded to the executor, which keeps their `{{tokens}}` intact
   * for Electron main to resolve at the wire.
   */
  secretVariables?: Record<string, SecretValue>;
  /**
   * Names in `variables` or `secretVariables` that resolve only where they are
   * written. A token for one that arrives through a value fails the run.
   */
  secretNames?: readonly string[];
  /**
   * Optional sink for pre-request / test script results produced by the
   * protocol. Protocols that run user scripts call this once per run so the
   * caller (typically `useRequestRunner`) can forward results to the
   * Console panel via `useRequestStore.setScriptResult`. Protocols without
   * a script pipeline may omit the call entirely.
   */
  onScriptResult?: (result: ProtocolScriptResult) => void;
  /**
   * Optional sink for an auth config the protocol refreshed during the run
   * (an expired OAuth2 token). The caller decides whether it may be written
   * back: the runner only persists it when the request owns that auth, never
   * when it was inherited from a folder or collection.
   */
  onAuthRefreshed?: (auth: AuthConfig) => void;
  /**
   * Optional sink for a transport-level failure (DNS, connect, TLS, proxy
   * refusal): the protocol still resolves with a status-0 placeholder so the
   * test script can run, but a Collection run must never score it a pass,
   * whatever the scripts asserted (CLI parity: `settleVerdict.transportError`).
   */
  onTransportError?: (message: string) => void;
  /** Optional sink for the URL and headers as sent, secret values masked (the console's view). */
  onRequestSent?: (sent: RequestEvidence) => void;
  /**
   * Per-protocol options that don't fit on the `Request` shape itself —
   * e.g. gRPC's transient proto content, or future cert overrides. Each
   * protocol defines its own keys; cross-protocol callers ignore unknown
   * entries. Intentionally untyped (`unknown`) so additions don't ripple
   * through the registry — the protocol module narrows internally.
   */
  protocolOptions?: Record<string, unknown>;
  /**
   * Live hooks for request/response streams run through `runRequest` (gRPC
   * server / client / bidi). `runRequest` still resolves once, after the
   * stream ends and the test script ran, with an aggregated response; these
   * hooks let an interactive caller watch and drive the stream meanwhile.
   * Without `onOpen`, a protocol sends the request's own message(s) and
   * half-closes (non-interactive runs — collection runner).
   */
  stream?: StreamRunHooks;
}

/** Typed text turned into outbound messages (a JSON array is one per element). */
export interface StreamRunInput {
  messages: unknown[];
  /** Keys the schema does not have; they are left out when sent. */
  unknownFields: string[];
}

/** Controls handed to `StreamRunHooks.onOpen` once the stream is open. */
export interface StreamRunControls {
  /** Read typed text as this run would: its variables filled in. Throws when it cannot be sent. */
  parse(text: string): StreamRunInput;
  /** Send one outbound message (client / bidi streams). */
  send(message: unknown): Promise<void>;
  /** Half-close the outbound side. */
  closeSend(): void;
  /** Cancel the whole call. `runRequest` still resolves (status CANCELLED). */
  cancel(): void;
}

export interface StreamRunHooks {
  /** Called once with live controls; when present the caller owns outbound sends. */
  onOpen?: (controls: StreamRunControls) => void;
  /** Called for each inbound message as it arrives. */
  onMessage?: (message: unknown) => void;
}

export interface ProtocolModule {
  /** Stable id used in URLs, code generators, analytics */
  id: string;
  /** Display label in mode picker */
  label: string;
  /** Which `Request` discriminator this protocol uses (or 'graphql'/'websocket' for non-Request protocols) */
  tabType: ProtocolTabType;
  /** Construct a default empty Request for this protocol */
  defaultRequest: () => Request;
  /** Execute the request and resolve to a Response (or throw) */
  runRequest: (request: Request, ctx: RunContext) => Promise<Response>;
  /** Optional: code-generator entries this protocol contributes */
  codeGenerators?: Record<string, (request: Request) => string>;
  /**
   * Substitute `{{var}}` references in the request shape. Per-protocol
   * because each protocol's request has different stringy fields (HTTP:
   * url, headers, params, body.raw; gRPC: url, metadata, message;
   * GraphQL: HTTP-shaped but `body.raw` is a structured JSON envelope).
   *
   * Pure — does not mutate the input. The DAG executor and the legacy
   * linear workflow executor call this BEFORE `runRequest` so the wire
   * bytes reflect the resolved variables and auth signing (which runs at
   * the wire) sees the final form.
   *
   * Optional: protocols that don't need pre-call substitution (e.g.
   * session-based MCP/SSE, which aren't invoked through the executor)
   * may omit it. The executor falls back to the identity function in
   * that case and logs a one-time warning to surface the gap.
   */
  injectVariables?: (
    request: Request,
    variables: Record<string, string>,
    secretNames?: readonly string[]
  ) => Request;
  /**
   * Open a long-lived streaming connection. Only defined on protocols
   * whose `runRequest` doesn't apply — SSE (server-push), WebSocket
   * (full-duplex). The DAG executor's streaming-node executors
   * (`sseSubscribe`, `wsExchange`) call this; legacy paths never do.
   *
   * `request` is `unknown` because not every streaming protocol's
   * input shape fits the `Request` discriminated union — WebSocket
   * has no `Request` variant and is invoked with an inline `{ type:
   * 'websocket', url }` shape. Each implementer narrows internally
   * (`if (req.type !== 'sse') throw ...`). Mirrors the precedent set
   * by `RunContext.protocolOptions: Record<string, unknown>`.
   *
   * MCP is session-based JSON-RPC; it uses `runJsonRpc` (defined on
   * the MCP module specifically) rather than `startStream`.
   */
  startStream?: (request: unknown, ctx: RunContext) => Promise<ProtocolStreamHandle>;
  /**
   * Optional: how a tab owns a long-lived connection of this protocol. Closing
   * a tab runs it through `cleanupConnectionLifecycle`, so the request store
   * tears connections down without importing their stores or managers.
   */
  connectionLifecycle?: ConnectionLifecycle;
}

/**
 * Handle to a streaming protocol connection. Returned by
 * `ProtocolModule.startStream`. The executor iterates `events` until
 * a completion policy fires, then calls `close()`. `ctx.signal` aborts
 * both halves; the protocol implementation must honour it.
 */
export interface ProtocolStreamHandle {
  /**
   * Async iterable of typed events. The protocol module owns the event
   * shape (SSE: `ParsedSseEvent`; WebSocket: raw frame data). The
   * iterable ends when the server closes the stream, `close()` is
   * called, or `ctx.signal` aborts.
   */
  events: AsyncIterable<unknown>;
  /** Force the stream to close. Idempotent. Best-effort — server-side
   *  closes may already be in flight when this is called. */
  close: () => Promise<void>;
}

export interface ProtocolRegistry {
  register(module: ProtocolModule): void;
  get(id: string): ProtocolModule | undefined;
  list(): ProtocolModule[];
}
