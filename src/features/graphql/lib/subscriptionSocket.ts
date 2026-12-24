import { checkBrowserSocketTargetFromSettings } from '@/lib/shared/browserSocketPolicy';
import { isElectron } from '@/lib/shared/platform';
import { ElectronGraphQLSocket, type MainSideHandshakeAuth } from './electronGraphQLSocket';

/** Subprotocol of the modern graphql-ws protocol. */
export const GRAPHQL_TRANSPORT_WS_SUBPROTOCOL = 'graphql-transport-ws';
/**
 * Subprotocol of Apollo's legacy `subscriptions-transport-ws` protocol. The
 * name collision with the `graphql-ws` npm package is historical.
 */
export const LEGACY_GRAPHQL_WS_SUBPROTOCOL = 'graphql-ws';

/** What `auto` offers in Sec-WebSocket-Protocol, in preference order. */
export const AUTO_SUBPROTOCOLS = [GRAPHQL_TRANSPORT_WS_SUBPROTOCOL, LEGACY_GRAPHQL_WS_SUBPROTOCOL];

/**
 * The slice of the WebSocket interface the subscription clients use. Satisfied
 * by the browser `WebSocket` and by `ElectronGraphQLSocket` (the IPC bridge).
 */
export interface SubscriptionSocket {
  readonly protocol: string;
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export const SOCKET_OPEN = 1;

/** The payload every subscription protocol sends for an operation. */
export interface SubscriptionOperation {
  query: string;
  variables?: Record<string, unknown>;
  /** Selects the operation when the document holds several. Omitted when absent. */
  operationName?: string;
}

/** Terminal-aware callbacks shared by the hand-rolled protocol clients. */
export interface SubscriptionSink {
  /** Connection established; `protocol` is the negotiated wire protocol. */
  connected(protocol: string): void;
  next(value: unknown): void;
  /** Terminal failure (transport or operation). */
  error(err: unknown): void;
  complete(): void;
}

/** Operation payload with `operationName` only when set (servers reject `null` in some cases). */
export function operationPayload(op: SubscriptionOperation): Record<string, unknown> {
  return {
    query: op.query,
    ...(op.variables !== undefined ? { variables: op.variables } : {}),
    ...(op.operationName ? { operationName: op.operationName } : {}),
  };
}

/** http(s) → ws(s); ws(s) URLs pass through. */
export function toWebSocketUrl(url: string): string {
  return url.replace(/^http:\/\//, 'ws://').replace(/^https:\/\//, 'wss://');
}

/** ws(s) → http(s); http(s) URLs pass through. Used by graphql-sse. */
export function toHttpUrl(url: string): string {
  return url.replace(/^ws:\/\//, 'http://').replace(/^wss:\/\//, 'https://');
}

/**
 * Open a WebSocket offering `protocols`. Desktop tunnels over the WS IPC bridge
 * (renderer-direct ws: is CSP-blocked) and sends `headers` on the handshake;
 * the browser API cannot set handshake headers, so web callers carry
 * credentials in the protocol's connection payload instead. `mainSide`
 * (desktop only) carries opaque SecretRef auth resolved by Electron main.
 */
export function openSubscriptionSocket(
  url: string,
  protocols: string[],
  headers: Record<string, string>,
  mainSide?: MainSideHandshakeAuth
): SubscriptionSocket {
  assertWebSocketUrl(url);
  if (isElectron()) return new ElectronGraphQLSocket(url, protocols, headers, mainSide);
  assertBrowserSocketTargetAllowed(url);
  return new WebSocket(url, protocols) as unknown as SubscriptionSocket;
}

/**
 * Web only: refuse loopback / private-network targets before the browser
 * connects directly — the Worker's SSRF guard never sees these sockets (#898).
 * Throws synchronously so `connect()` reports it immediately.
 */
export function assertBrowserSocketTargetAllowed(url: string): void {
  if (isElectron()) return;
  const target = checkBrowserSocketTargetFromSettings(url);
  if (!target.ok) throw new Error(`Connection refused: ${target.error}`);
}

/**
 * Throw synchronously on a URL no WebSocket can open (malformed, unresolved
 * `{{var}}`, wrong scheme) so callers fail fast instead of waiting for the
 * connect timeout — graphql-ws would otherwise swallow the constructor error
 * inside its async connect loop.
 */
export function assertWebSocketUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SyntaxError(`Invalid WebSocket URL: ${url}`);
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new SyntaxError(
      `Invalid WebSocket URL scheme "${parsed.protocol}" (expected ws/wss or http/https)`
    );
  }
}

/** Human-readable message for an error value from any protocol client. */
export function describeSubscriptionError(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message;
  if (Array.isArray(err)) {
    const parts = err.map((e) => describeSubscriptionError(e, String(e)));
    return parts.length > 0 ? parts.join(', ') : fallback;
  }
  if (err && typeof err === 'object') {
    const o = err as { message?: unknown; reason?: unknown; code?: unknown };
    if (typeof o.message === 'string' && o.message) return o.message;
    const reason = typeof o.reason === 'string' ? o.reason : '';
    if (typeof o.code === 'number') {
      return `Connection closed (${o.code}${reason ? `: ${reason}` : ''})`;
    }
    if (reason) return reason;
  }
  if (typeof err === 'string' && err) return err;
  return fallback;
}
