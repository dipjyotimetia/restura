import { randomUUID } from 'node:crypto';
import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { ProtocolSecretValue as SecretVariable } from '@shared/protocol/types';
import { createLogger } from '@shared/runtime/logger';
import { SOCKETIO_RESERVED_EVENTS, socketioChannels } from '@shared/socketio-constants';
import { prepareIncomingArgs, SOCKETIO_MAX_INCOMING_BYTES } from '@shared/socketio-payload';
import { socketIoConnectUrl } from '@shared/socketio-url';
import { ipcMain } from 'electron';
import type * as SocketIoClient from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { IPC } from '../../shared/channels';
import { createKeyedRateLimiter } from '../ipc/ipc-rate-limiter';
import { emitTo } from '../ipc/ipc-utils';
import {
  assertTrustedSender,
  createValidatedEventHandler,
  SocketIoConnectSchema,
  SocketIoDisconnectSchema,
  SocketIoEmitSchema,
  SocketIoReplyAckSchema,
  validateIpcInput,
} from '../ipc/ipc-validators';
import { StreamRegistry } from '../ipc/stream-registry';
import { getExecutionPolicy } from '../security/execution-policy';
import {
  activeProxy,
  type PolicyTransportConfig,
  policyConnectOptions,
  resolvePolicyAddress,
  resolvePolicyTransport,
  tunnelTarget,
} from '../security/policy-transport';
import { createProxiedAgent } from '../security/proxy-tunnel';
import { createPinnedLookup, type SafeAddress } from '../security/safe-connect';
import {
  redactDeep,
  resolveSecretSubstitution,
  secretVariableError,
} from '../security/secret-substitution';
import {
  createGrowingSecretRedactor,
  type GrowingSecretRedactor,
} from '../security/ws-handshake-auth';
import { createPinnedPollingTransport } from './socketio-pinned-polling';
import { substituteSocketIoConnect } from './socketio-secret-vars';

const log = createLogger('socketio');

export const socketIoRateLimiter = createKeyedRateLimiter(20, 60_000);

// socket.io-client is loaded lazily on first connect so it doesn't evaluate at
// app boot (the static import ran before app.whenReady via main.ts). The connect
// handler is async, so a dynamic import() is fine here — and it keeps module
// mocking working in the DNS-pinning regression tests. Memoized.
//
// The cast pins the runtime import to the CJS module shape: under nodenext this
// file is CJS, so `import type { Socket }` above resolves the CJS build, while a
// bare `await import()` resolves the ESM build — TS treats the two `io` types as
// distinct. Casting unifies them with the rest of the file.
type SocketIoModule = typeof SocketIoClient;
let _sio: SocketIoModule | undefined;
const getSocketIo = async (): Promise<SocketIoModule> =>
  (_sio ??= (await import('socket.io-client')) as unknown as SocketIoModule);

/**
 * Map the configured transport names to transport classes. `websocket` is
 * engine.io's Node `ws` transport (`ws` never follows handshake redirects —
 * engine.io doesn't forward `followRedirects`). `polling` is replaced with a
 * transport that never follows HTTP redirects (see socketio-pinned-polling.ts):
 * the stock one re-issues 3xx itself without the pinned agent and replays
 * extraHeaders to the new host.
 */
function resolveTransports(
  sio: SocketIoModule,
  names: ReadonlyArray<'websocket' | 'polling'>
): SocketIoClient.ManagerOptions['transports'] {
  const polling = createPinnedPollingTransport(sio.Fetch);
  return names.map((name) => (name === 'polling' ? polling : sio.NodeWebSocket));
}

const MAX_CONCURRENT_SOCKETIO_CONNECTIONS = 50;
const DEFAULT_ACK_TIMEOUT_MS = 15_000;
/** Unanswered server-requested acks kept per connection; oldest dropped beyond this. */
const MAX_PENDING_SERVER_ACKS = 500;

function resolveSocketIoExecutionPolicy<T extends PolicyTransportConfig>(config: T) {
  return resolvePolicyTransport(config);
}

/**
 * The agent behind every transport of one connection: a tunnel through the
 * proxy when one applies, else a dial pinned to the validated address.
 */
function createConnectionAgent(
  policyConfig: PolicyTransportConfig,
  pinned: SafeAddress | undefined
): HttpAgent {
  const target = tunnelTarget(policyConfig.url);
  const tlsOptions = target.secure ? policyConnectOptions(policyConfig) : {};
  const proxy = activeProxy(policyConfig);
  if (proxy) return createProxiedAgent(proxy, target, tlsOptions);
  if (!pinned) throw new Error('Direct connection has no validated address to dial');
  const lookup = createPinnedLookup(pinned.host, pinned.ip);
  return target.secure ? new HttpsAgent({ lookup, ...tlsOptions }) : new HttpAgent({ lookup });
}

interface ActiveSocketIO {
  socket: Socket;
  connectionId: string;
  url: string;
  createdAt: number;
  /** webContents ID of the renderer that opened this connection */
  webContentsId: number;
  explicitlyClosed: boolean;
  pendingAcks: Map<string, NodeJS.Timeout>;
  /** Server-requested ack callbacks awaiting the user's reply, keyed by serverAckId. */
  serverAcks: Map<string, (...args: unknown[]) => void>;
  /** Pinned-DNS agent backing every transport for this connection; destroyed on teardown. */
  agent: HttpAgent;
  /** Scrubs every desktop secret this connection resolved (connect, emits, acks — #890). */
  redactor: GrowingSecretRedactor;
  /** Emits and ack replies go out in call order even while one awaits a secret (#890). */
  sendChain: Promise<unknown>;
}

/** Tear down a connection's transport + timers + pinned agent. */
function disposeSocketIo(entry: ActiveSocketIO): void {
  entry.explicitlyClosed = true;
  for (const t of entry.pendingAcks.values()) clearTimeout(t);
  entry.pendingAcks.clear();
  entry.serverAcks.clear();
  try {
    entry.socket.disconnect();
  } catch {
    /* ignore */
  }
  try {
    entry.agent.destroy();
  } catch {
    /* ignore */
  }
}

// Shared connection bookkeeping (map + same-id replace + renderer-destroyed
// cleanup + disposeAll), with disposeSocketIo as the dispose seam. Socket.IO
// keeps direct emitTo with `socketioChannels` (its channel names are builder
// functions, not the eventChannel(prefix,id) shape registry.emit uses), so the
// registry is used purely for bookkeeping here.
const activeConnections = new StreamRegistry<ActiveSocketIO>({ dispose: disposeSocketIo });

/** engine.io reports a websocket 3xx as a bare "websocket error"; name the cause. */
function connectErrorMessage(err: Error & { description?: { message?: unknown } }): string {
  const detail = err.description?.message;
  const status =
    typeof detail === 'string' ? /Unexpected server response: (3\d\d)/.exec(detail) : null;
  return status
    ? `Server redirected the Socket.IO handshake (HTTP ${status[1]}); redirects aren't followed`
    : err.message;
}

type SendResult = { success: boolean; error?: string };
type SecretVariables = Record<string, SecretVariable>;

/** Run `send` after every earlier emit / ack reply of this connection settled (#890). */
function inOrder(entry: ActiveSocketIO, send: () => Promise<SendResult>): Promise<SendResult> {
  const result = entry.sendChain.then(send, send);
  entry.sendChain = result.catch(() => undefined);
  return result;
}

/**
 * The event name and args with desktop secret variables (#890) substituted, the
 * plaintext added to the connection's redactor before anything is sent (an
 * instant echo must already be scrubbed). Plain sends pass through unchanged.
 */
async function resolveSend(
  entry: ActiveSocketIO,
  ownerId: number,
  config: { eventName: string; args: unknown[]; secretVariables?: SecretVariables | undefined }
): Promise<{ ok: true; value: [string, unknown[]] } | { ok: false; error: string }> {
  if (!config.secretVariables) return { ok: true, value: [config.eventName, config.args] };
  let sub: Awaited<ReturnType<typeof resolveSecretSubstitution>>;
  try {
    sub = await resolveSecretSubstitution(config.secretVariables);
  } catch (err) {
    return { ok: false, error: secretVariableError(err) };
  }
  const value: [string, unknown[]] = [sub.text(config.eventName), sub.deep(config.args)];
  entry.redactor.add(sub.secrets);
  // The connection may have gone while the secret resolved.
  const current = activeConnections.getForOwner(entry.connectionId, ownerId);
  if (current !== entry || !entry.socket.connected) return { ok: false, error: 'Not connected' };
  return { ok: true, value };
}

export function registerSocketIoHandlerIPC(): void {
  // socketio:connect is handled manually so we can capture event.sender.id
  // and target IPC emissions to the originating renderer window.
  ipcMain.handle(IPC.socketio.connect, async (event, rawConfig: unknown) => {
    assertTrustedSender(IPC.socketio.connect, event);
    const validated = validateIpcInput(SocketIoConnectSchema, rawConfig, IPC.socketio.connect);
    let config = validated;
    const connectionId = config.connectionId;
    const webContentsId = event.sender.id;

    let policyConfig: ReturnType<typeof resolveSocketIoExecutionPolicy>;
    try {
      policyConfig = resolveSocketIoExecutionPolicy({
        url: config.url,
        timeout: config.timeout,
      });
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Connection policy rejected',
      };
    }

    if (!socketIoRateLimiter.check(webContentsId)) {
      return { success: false, error: 'Rate limit exceeded. Please wait before connecting.' };
    }

    if (
      activeConnections.size() + activeConnections.pendingCount() >=
      MAX_CONCURRENT_SOCKETIO_CONNECTIONS
    ) {
      return { success: false, error: 'Too many open Socket.IO connections.' };
    }

    // Reserve this renderer's id synchronously before DNS or transport
    // construction. Another renderer may independently use the same external id.
    const claim = activeConnections.reserveClaim(connectionId, event.sender);
    if (!claim) return { success: false, error: 'Not connected' };

    // Scrubs desktop secrets (#890) from everything sent back to the renderer.
    const redactor = createGrowingSecretRedactor();
    const redact = redactor.redact;

    try {
      if (validated.secretVariables) {
        // After the rate / capacity gates (no free keychain or vault lookups)
        // and BEFORE the SSRF check, which must see the final URL.
        try {
          const sub = await resolveSecretSubstitution(validated.secretVariables);
          redactor.add(sub.secrets);
          config = substituteSocketIoConnect(validated, sub);
          policyConfig = resolveSocketIoExecutionPolicy({
            url: config.url,
            timeout: config.timeout,
          });
        } catch (err) {
          if (!activeConnections.isClaimLive(claim))
            return { success: false, error: 'Not connected' };
          return { success: false, error: redact(secretVariableError(err)) };
        }
        if (!activeConnections.isClaimLive(claim))
          return { success: false, error: 'Not connected' };
      }

      // Resolve + validate once, then PIN every transport to that IP. socket.io
      // re-resolves DNS on connect (and on each reconnect), so a one-shot
      // pre-flight check leaves a rebind/TOCTOU window open — matching the WS and
      // gRPC handlers, we close it. engine.io-client forwards `agent` to both the
      // `ws` (websocket) and our redirect-free polling transport, so a single
      // agent carrying a pinned `lookup` covers both. Neither transport follows
      // redirects (a 3xx can't move the connection to an unvalidated host). The
      // URL keeps the original hostname so SNI + Host header stay correct.
      let pinned: SafeAddress | undefined;
      try {
        pinned = await resolvePolicyAddress(policyConfig, {
          ...getExecutionPolicy().security,
          allowedSchemes: ['http:', 'https:', 'ws:', 'wss:'],
        });
      } catch (err) {
        return {
          success: false,
          error: redact(err instanceof Error ? err.message : 'URL rejected by SSRF policy'),
        };
      }

      // Renderer destruction/module teardown may invalidate the reservation
      // while DNS is pending. Never load/start a transport for a stale claim.
      if (!activeConnections.isClaimLive(claim)) {
        return { success: false, error: 'Not connected' };
      }

      try {
        // The host the SSRF guard checked: never pass io() the raw URL.
        const connectUrl = socketIoConnectUrl(config.url, config.namespace);
        const sio = await getSocketIo();
        if (!activeConnections.isClaimLive(claim)) {
          return { success: false, error: 'Not connected' };
        }
        const agent = createConnectionAgent(policyConfig, pinned);

        const socket = sio.io(connectUrl, {
          path: config.path ?? '/socket.io',
          auth: config.auth ?? {},
          query: config.query ?? {},
          extraHeaders: config.extraHeaders ?? {},
          transports: resolveTransports(sio, config.transports ?? ['websocket', 'polling']),
          reconnection: config.reconnection ?? true,
          reconnectionAttempts: config.reconnectionAttempts ?? 5,
          reconnectionDelay: config.reconnectionDelay ?? 1_000,
          reconnectionDelayMax: config.reconnectionDelayMax ?? 5_000,
          randomizationFactor: config.randomizationFactor ?? 0.5,
          timeout: policyConfig.timeout,
          rejectUnauthorized: policyConfig.verifySsl,
          // Always a fresh Manager: each IPC connection owns its agent + DNS pin
          // (disposed with it). A multiplexed Manager for a second namespace on
          // the same host would ignore this call's headers/query/transports/agent
          // and break when the first connection disposes. `config.forceNew` is
          // therefore always effectively true here.
          forceNew: true,
          autoConnect: true,
          // Cap inbound websocket frames like the WebSocket handler (an
          // oversize frame closes the transport). Polling's cap is in the pinned
          // polling transport; prepareIncomingArgs drops oversize events before IPC.
          transportOptions: { websocket: { maxPayload: SOCKETIO_MAX_INCOMING_BYTES } },
          // engine.io types `agent` as string|boolean for historical reasons, but
          // at runtime it forwards the value straight to ws / http(s).request,
          // both of which accept an http(s).Agent. Cast at the boundary.
          agent: agent as unknown as boolean,
        });

        const entry: ActiveSocketIO = {
          socket,
          connectionId,
          url: connectUrl,
          createdAt: Date.now(),
          webContentsId,
          explicitlyClosed: false,
          pendingAcks: new Map(),
          serverAcks: new Map(),
          agent,
          redactor,
          sendChain: Promise.resolve(),
        };

        socket.on('connect', () => {
          if (activeConnections.get(connectionId, webContentsId) !== entry) return;
          emitTo(webContentsId, socketioChannels.open(connectionId), { socketId: socket.id });
        });

        socket.on('disconnect', (reason: string) => {
          if (activeConnections.get(connectionId, webContentsId) !== entry) return;
          if (!entry.explicitlyClosed) {
            // A transport drop / ping timeout keeps the socket active and the
            // manager reconnects on its own: tell the renderer so it shows
            // "reconnecting" instead of a transient, actionable "disconnected".
            const willReconnect = socket.active && socket.io.reconnection();
            emitTo(webContentsId, socketioChannels.close(connectionId), {
              reason: redact(reason),
              willReconnect,
            });
            // Terminal (server-initiated disconnect, or reconnection off, so no
            // automatic reconnect): release the entry so it stops counting
            // against the connection cap.
            if (!willReconnect) activeConnections.cancel(connectionId, webContentsId);
          }
        });

        socket.on('connect_error', (err: Error) => {
          if (activeConnections.get(connectionId, webContentsId) !== entry) return;
          log.warn('connect error', { connectionId, error: redact(err.message) });
          // False for a middleware refusal (the socket deactivates) or with
          // reconnection off: the renderer must stop showing "connecting".
          const willRetry = socket.active && socket.io.reconnection();
          emitTo(webContentsId, socketioChannels.error(connectionId), {
            message: redact(connectErrorMessage(err)),
            willRetry,
          });
          // Nothing will retry: release the entry (and its socket + pinned
          // agent) so it stops counting against the connection cap.
          if (!willRetry) activeConnections.cancel(connectionId, webContentsId);
        });

        const manager = socket.io;
        manager.on('reconnect_attempt', (attempt: number) => {
          if (activeConnections.get(connectionId, webContentsId) !== entry) return;
          emitTo(webContentsId, socketioChannels.reconnectAttempt(connectionId), { attempt });
        });
        manager.on('reconnect', (attempt: number) => {
          if (activeConnections.get(connectionId, webContentsId) !== entry) return;
          emitTo(webContentsId, socketioChannels.reconnect(connectionId), { attempt });
        });
        manager.on('reconnect_failed', () => {
          if (activeConnections.get(connectionId, webContentsId) !== entry) return;
          emitTo(webContentsId, socketioChannels.reconnectFailed(connectionId));
          activeConnections.cancel(connectionId, webContentsId);
        });

        // Forwards application events; lifecycle events above already cover
        // SOCKETIO_RESERVED_EVENTS. A server-requested ack callback is kept
        // here (functions can't cross IPC) and answered via replyAck.
        socket.onAny((eventName: string, ...rawArgs: unknown[]) => {
          if (activeConnections.get(connectionId, webContentsId) !== entry) return;
          if (SOCKETIO_RESERVED_EVENTS.has(eventName)) return;
          const { args, ack, oversizeBytes } = prepareIncomingArgs(rawArgs);
          if (oversizeBytes !== undefined) {
            log.warn('oversize event dropped', { connectionId, eventName, bytes: oversizeBytes });
          }
          let serverAckId: string | undefined;
          if (ack) {
            serverAckId = randomUUID();
            entry.serverAcks.set(serverAckId, ack);
            if (entry.serverAcks.size > MAX_PENDING_SERVER_ACKS) {
              const oldest = entry.serverAcks.keys().next().value;
              if (oldest !== undefined) entry.serverAcks.delete(oldest);
            }
          }
          // A server reflecting a resolved secret must not hand it to the renderer.
          emitTo(webContentsId, socketioChannels.event(connectionId), {
            eventName: redact(eventName),
            args: redactor.active ? redactDeep(args, redact) : args,
            ...(serverAckId ? { serverAckId } : {}),
          });
        });

        // Commit only the exact live reservation. For reconnects, also require
        // the original owner entry to still be current so stale work cannot
        // replace a newer connection.
        if (!activeConnections.commitClaim(claim, event.sender, entry)) {
          disposeSocketIo(entry);
          return { success: false, error: 'Not connected' };
        }

        return { success: true };
      } catch (err) {
        const message = redact(err instanceof Error ? err.message : 'Failed to connect');
        log.warn('connect failed', { connectionId, error: message });
        return {
          success: false,
          error: message,
        };
      }
    } finally {
      activeConnections.releaseClaim(claim);
    }
  });

  ipcMain.handle(
    IPC.socketio.emit,
    createValidatedEventHandler(IPC.socketio.emit, SocketIoEmitSchema, async (config, event) => {
      const entry = activeConnections.getForOwner(config.connectionId, event.sender.id);
      if (!entry) {
        return { success: false, error: 'Not connected' };
      }
      if (!entry.socket.connected) {
        return { success: false, error: 'Socket is not currently connected' };
      }
      return inOrder(entry, async () => {
        const resolved = await resolveSend(entry, event.sender.id, config);
        if (!resolved.ok) return { success: false, error: resolved.error };
        const [eventName, args] = resolved.value;
        try {
          // Per-emit modifiers (SIO-5). Both return the socket with a one-shot flag set.
          let emitter: Socket = entry.socket;
          if (config.volatile) emitter = emitter.volatile;
          if (config.compress === false) emitter = emitter.compress(false);
          if (config.ackId) {
            const ackId = config.ackId;
            const timeoutMs = config.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;
            const webContentsId = entry.webContentsId;

            const timeoutHandle = setTimeout(() => {
              entry.pendingAcks.delete(ackId);
              emitTo(webContentsId, socketioChannels.ack(entry.connectionId), {
                ackId,
                error: 'timeout',
              });
            }, timeoutMs);
            entry.pendingAcks.set(ackId, timeoutHandle);

            emitter.emit(eventName, ...args, (...ackArgs: unknown[]) => {
              const handle = entry.pendingAcks.get(ackId);
              if (handle === undefined) return; // already timed out
              clearTimeout(handle);
              entry.pendingAcks.delete(ackId);
              const { args: replyArgs } = prepareIncomingArgs(ackArgs);
              emitTo(webContentsId, socketioChannels.ack(entry.connectionId), {
                ackId,
                args: entry.redactor.active
                  ? redactDeep(replyArgs, entry.redactor.redact)
                  : replyArgs,
              });
            });
          } else {
            emitter.emit(eventName, ...args);
          }
          return { success: true };
        } catch (err) {
          return {
            success: false,
            error: entry.redactor.redact(err instanceof Error ? err.message : 'Emit failed'),
          };
        }
      });
    })
  );

  ipcMain.handle(
    IPC.socketio.replyAck,
    createValidatedEventHandler(
      IPC.socketio.replyAck,
      SocketIoReplyAckSchema,
      async (config, event) => {
        const entry = activeConnections.getForOwner(config.connectionId, event.sender.id);
        if (!entry) return { success: false, error: 'Not connected' };
        if (!entry.serverAcks.has(config.serverAckId)) {
          return { success: false, error: 'Acknowledgement already answered or expired' };
        }
        return inOrder(entry, async () => {
          const resolved = await resolveSend(entry, event.sender.id, {
            eventName: '',
            ...config,
          });
          if (!resolved.ok) return { success: false, error: resolved.error };
          const ack = entry.serverAcks.get(config.serverAckId);
          if (!ack) {
            return { success: false, error: 'Acknowledgement already answered or expired' };
          }
          entry.serverAcks.delete(config.serverAckId);
          try {
            ack(...resolved.value[1]);
            return { success: true };
          } catch (err) {
            return {
              success: false,
              error: entry.redactor.redact(err instanceof Error ? err.message : 'Ack reply failed'),
            };
          }
        });
      }
    )
  );

  ipcMain.handle(
    IPC.socketio.disconnect,
    createValidatedEventHandler(
      IPC.socketio.disconnect,
      SocketIoDisconnectSchema,
      async (config, event) => {
        // A connect still pending (DNS / lazy socket.io load) is cancelled
        // outright so it can never open a zombie socket after the renderer asked
        // to disconnect (#908, parity with websocket-handler).
        activeConnections.cancelClaim(config.connectionId, event.sender.id);
        activeConnections.cancelForOwner(config.connectionId, event.sender.id);
        return { success: true };
      }
    )
  );
}

export function stopSocketIoCleanup(): void {
  activeConnections.clearClaims();
  activeConnections.disposeAll();
}
