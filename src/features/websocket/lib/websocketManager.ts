import { redactUrlCredentialsForStorage } from '@shared/collections/postman/text-redaction';
import {
  decodeWsBinaryFrame,
  encodeWsBinaryFrame,
  WS_IPC_MAX_MESSAGE_LENGTH,
} from '@shared/protocol/ws-binary-codec';
import { parseHexBytes } from '@shared/protocol/ws-frame';
import type { SecretValue } from '@shared/secrets/secret-ref';
import {
  bufferReceivedMessage,
  flushReceivedMessages,
  useWebSocketStore,
} from '@/features/websocket/store/useWebSocketStore';
import { checkBrowserSocketTargetFromSettings } from '@/lib/shared/browserSocketPolicy';
import { bindConnectionManager } from '@/lib/shared/connection-lifecycle';
import { ipcErrorMessage } from '@/lib/shared/ipcErrorMessage';
import { getElectronAPI, isElectron } from '@/lib/shared/platform';
import { createChannelBinder } from '@/lib/shared/streaming/channelBinding';
import { connectionChannels } from '@/lib/shared/streaming/desktopStreamAdapter';
import type { AuthConfig } from '@/types';
import { EVENT_PREFIX } from '../../../../electron/shared/channels';
import { reportRefusedSend } from './reportRefusedSend';
import {
  attachControlFrameListeners,
  clearPingRtt,
  describeClose,
  recordNegotiation,
  sendElectronPing,
  WEB_PING_UNSUPPORTED,
  type WsCloseOptions,
} from './wsControlFrames';
import { describeWebSocketHandshakeFailure, validateWebSocketUrl } from './wsUrl';

/**
 * Every `ws:*` channel of a connection (control frames included), bound and
 * cleared by connection id so a reconnect or `disconnect()` clears whatever
 * an earlier attempt left on the same id.
 */
const wsChannels = createChannelBinder({
  bridge: () => getElectronAPI()?.websocket,
  channels: (id) => connectionChannels(EVENT_PREFIX.ws, id),
});

export interface WsSendOptions {
  display?: string;
  secretVariables?: Record<string, SecretValue>;
  json?: boolean;
}

export interface ConnectArgs {
  url: string;
  /** `url` as the log shows it, secrets masked. */
  displayUrl: string;
  protocols?: string[] | undefined;
  headers?: Record<string, string> | undefined;
  /** Handle-backed handshake auth applied in main (#894); desktop only. */
  auth?: AuthConfig | undefined;
  /** SecretRefs of `{{secret}}` tokens left in url/headers/protocols/auth (#890); desktop only. */
  secretVariables?: Record<string, SecretValue> | undefined;
  /** Before a reconnect: the args with a renewed login, if the old one ran out. */
  renew?: (() => Promise<Partial<ConnectArgs> | undefined>) | undefined;
}

class WebSocketManager {
  private connections: Map<string, WebSocket> = new Map();
  private electronConnections: Set<string> = new Set();
  private reconnectTimeouts: Map<string, NodeJS.Timeout> = new Map();
  private connectionTimeouts: Map<string, NodeJS.Timeout> = new Map();
  private heartbeatIntervals: Map<string, NodeJS.Timeout> = new Map();
  /** Args of the last connect, replayed verbatim by auto-reconnect (#902). */
  private connectArgs: Map<string, ConnectArgs> = new Map();
  /** Token of the live desktop attempt; stale IPC events/results are ignored (#908). */
  private electronAttempts: Map<string, symbol> = new Map();
  /** Pending "connection stayed open long enough" timers that reset the retry counter. */
  private stabilityTimers: Map<string, NodeJS.Timeout> = new Map();
  private static DEFAULT_CONNECTION_TIMEOUT = 30000; // 30 seconds
  /** An open connection must survive this long before the reconnect counter resets. */
  private static STABLE_OPEN_MS = 10_000;

  /**
   * Close codes that retrying cannot fix: 1008 (policy violation) and 4400-4499
   * (app-level client errors, e.g. 4401 unauthorized / 4403 forbidden).
   */
  private static isTerminalCloseCode(code: number): boolean {
    return code === 1008 || (code >= 4400 && code <= 4499);
  }

  private clearStabilityTimer(connectionId: string): void {
    const t = this.stabilityTimers.get(connectionId);
    if (t) {
      clearTimeout(t);
      this.stabilityTimers.delete(connectionId);
    }
  }

  connect(
    connectionId: string,
    url: string,
    protocols?: string[],
    headers?: Record<string, string>,
    auth?: AuthConfig,
    secretVariables?: Record<string, SecretValue>,
    displayUrl: string = redactUrlCredentialsForStorage(url),
    renew?: ConnectArgs['renew']
  ): void {
    const args = { url, displayUrl, protocols, headers, auth, secretVariables, renew };
    this.open(connectionId, args, false);
  }

  /** `isReconnect` keeps the attempt counter so maxReconnectAttempts is honoured. */
  private open(connectionId: string, args: ConnectArgs, isReconnect: boolean): void {
    const { url, displayUrl, protocols, headers } = args;
    // Close existing connection if any. A manual connect also cancels a pending
    // reconnect timer, which would otherwise later replace this connection.
    this.disconnect(connectionId, !isReconnect);
    this.connectArgs.set(connectionId, args);

    const store = useWebSocketStore.getState();

    const validation = validateWebSocketUrl(url);
    if (!validation.valid) {
      store.addMessage(connectionId, 'system', `Connection failed: ${validation.error}`);
      store.updateConnectionStatus(connectionId, 'disconnected');
      return;
    }

    // Desktop always uses the IPC bridge (`ws` in the main process): the
    // renderer's CSP forbids direct ws: connections in the packaged app, and
    // the main-process path adds custom headers + the DNS-pinned SSRF guard.
    if (isElectron()) {
      this.connectViaElectron(connectionId, args, isReconnect);
      return;
    }

    // Browser-direct: the Worker's SSRF guard never sees this socket (#898).
    const target = checkBrowserSocketTargetFromSettings(url);
    if (!target.ok) {
      store.addMessage(connectionId, 'system', `Connection refused: ${target.error}`);
      store.updateConnectionStatus(connectionId, 'disconnected');
      return;
    }

    store.updateConnectionStatus(connectionId, 'connecting');
    if (!isReconnect) store.setReconnectAttempts(connectionId, 0);

    // Browser path: the WebSocket API has no handshake-header support, so any
    // configured headers (auth headers included) are unusable here — say so
    // instead of letting an Authorization header vanish without a trace.
    if (headers && Object.keys(headers).length > 0) {
      store.addMessage(
        connectionId,
        'system',
        'Custom handshake headers, including auth headers, are not supported by the browser WebSocket API and were NOT sent. Use the desktop app to send handshake headers, or an API key sent as a query parameter.'
      );
    }

    try {
      const ws = protocols?.length ? new WebSocket(url, protocols) : new WebSocket(url);
      let opened = false;

      const timeoutId = setTimeout(() => {
        if (ws.readyState === WebSocket.CONNECTING) {
          // The timeout owns this close: detach first so the browser's
          // follow-up close(1006) cannot schedule a reconnect with no args.
          ws.onclose = null;
          ws.onerror = null;
          ws.close();
          store.addMessage(
            connectionId,
            'system',
            `Connection timeout after ${WebSocketManager.DEFAULT_CONNECTION_TIMEOUT / 1000}s`
          );
          store.updateConnectionStatus(connectionId, 'disconnected');
          this.connections.delete(connectionId);
          this.connectionTimeouts.delete(connectionId);
          this.connectArgs.delete(connectionId);
        }
      }, WebSocketManager.DEFAULT_CONNECTION_TIMEOUT);

      this.connectionTimeouts.set(connectionId, timeoutId);

      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        opened = true;
        const timeout = this.connectionTimeouts.get(connectionId);
        if (timeout) {
          clearTimeout(timeout);
          this.connectionTimeouts.delete(connectionId);
        }

        this.handleOpen(connectionId, displayUrl, ws.protocol, ws.extensions);
      };

      ws.onmessage = (event) => {
        // A socket replaced by a newer attempt on this id must not write into it.
        if (this.connections.get(connectionId) !== ws) return;
        if (event.data instanceof ArrayBuffer) {
          // Binary message
          const hexString = this.arrayBufferToHex(event.data);
          bufferReceivedMessage(connectionId, {
            type: 'received',
            content: hexString,
            dataType: 'binary',
            binaryData: event.data,
          });
        } else {
          // Text message
          bufferReceivedMessage(connectionId, {
            type: 'received',
            content: event.data,
            dataType: 'text',
          });
        }
      };

      ws.onerror = (error) => {
        // Before `open` the error is always followed by close(1006), which
        // logs the actionable handshake message; don't add an opaque one.
        if (!opened) return;
        const state = useWebSocketStore.getState();
        state.addMessage(connectionId, 'system', 'WebSocket error occurred');
        console.error('WebSocket error:', error);
      };

      ws.onclose = (event) => {
        this.connections.delete(connectionId);
        if (!opened && event.code === 1006) {
          useWebSocketStore
            .getState()
            .addMessage(connectionId, 'system', describeWebSocketHandshakeFailure(displayUrl));
        }
        this.handleClose(connectionId, event.code, event.reason);
      };

      this.connections.set(connectionId, ws);
    } catch (error) {
      const state = useWebSocketStore.getState();
      state.updateConnectionStatus(connectionId, 'disconnected');
      state.addMessage(
        connectionId,
        'system',
        `Failed to connect: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /** `close` (#915): optional RFC 6455 close code/reason; default 1000 "Client disconnected". */
  disconnect(connectionId: string, clearReconnect = true, close?: WsCloseOptions): void {
    const wasConnected =
      useWebSocketStore.getState().connections[connectionId]?.status === 'connected';
    clearPingRtt(connectionId);
    this.clearStabilityTimer(connectionId);
    // Land frames that arrived before the teardown.
    flushReceivedMessages(connectionId);
    // Clear any pending reconnect
    if (clearReconnect) {
      // Drop the resolved url/headers (may hold credentials) — nothing will replay them.
      this.connectArgs.delete(connectionId);
      const timeout = this.reconnectTimeouts.get(connectionId);
      if (timeout) {
        clearTimeout(timeout);
        this.reconnectTimeouts.delete(connectionId);
        // Nothing else is live while waiting to reconnect; settle the UI.
        const state = useWebSocketStore.getState();
        state.updateConnectionStatus(connectionId, 'disconnected');
        state.setReconnectAttempts(connectionId, 0);
      }
    }

    const connectionTimeout = this.connectionTimeouts.get(connectionId);
    if (connectionTimeout) {
      clearTimeout(connectionTimeout);
      this.connectionTimeouts.delete(connectionId);
    }

    this.stopHeartbeat(connectionId);

    // Handle Electron-managed connections — tracked from connectViaElectron,
    // so this also aborts an in-flight handshake (#908).
    if (this.electronConnections.has(connectionId)) {
      getElectronAPI()?.websocket?.disconnect({ connectionId, ...close });
      this.releaseElectron(connectionId);
      const state = useWebSocketStore.getState();
      if (close) state.addMessage(connectionId, 'system', describeClose(close));
      else if (wasConnected) state.addMessage(connectionId, 'system', 'Disconnected');
      state.updateConnectionStatus(connectionId, 'disconnected');
      state.setReconnectAttempts(connectionId, 0);
      return;
    }

    const ws = this.connections.get(connectionId);
    if (ws) {
      ws.onclose = null; // Prevent reconnect on intentional close
      if (close) ws.close(close.code, close.reason ?? '');
      else ws.close(1000, 'Client disconnected');
      this.connections.delete(connectionId);

      const state = useWebSocketStore.getState();
      if (close) state.addMessage(connectionId, 'system', describeClose(close));
      else if (wasConnected) state.addMessage(connectionId, 'system', 'Disconnected');
      state.updateConnectionStatus(connectionId, 'disconnected');
      state.setReconnectAttempts(connectionId, 0);
    }
  }

  /** True when Electron main sends this connection's frames (and can resolve secrets, #890). */
  resolvesSecretsInMain(connectionId: string): boolean {
    return this.electronConnections.has(connectionId);
  }

  /**
   * `options.display` overrides the transcript copy of a sent frame — used to
   * keep resolved secret `{{var}}` values out of the message log (#927).
   * `secretVariables` (desktop text frames) are resolved by main (#890).
   */
  send(connectionId: string, message: string | ArrayBuffer, options: WsSendOptions = {}): boolean {
    // Handle Electron-managed connections
    if (this.electronConnections.has(connectionId)) {
      const api = getElectronAPI();
      if (!api?.websocket) return false;

      const state = useWebSocketStore.getState();
      if (message instanceof ArrayBuffer) {
        // IPC carries base64 (shared codec, same as main); hex is display-only.
        const encoded = encodeWsBinaryFrame(message);
        if (encoded.length > WS_IPC_MAX_MESSAGE_LENGTH) {
          // Main's ws:send schema would reject it silently — refuse up front.
          state.addMessage(
            connectionId,
            'system',
            `Binary frame too large to send (${message.byteLength} bytes; desktop limit is ${(WS_IPC_MAX_MESSAGE_LENGTH / 4) * 3} bytes)`
          );
          return false;
        }
        const hexString = this.arrayBufferToHex(message);
        reportRefusedSend(
          connectionId,
          api.websocket.send({ connectionId, message: encoded, binary: true })
        );
        state.addMessage(connectionId, 'sent', options.display ?? hexString, 'binary', message);
      } else {
        if (message.length > WS_IPC_MAX_MESSAGE_LENGTH) {
          // Same ws:send cap as binary: main's schema would reject it.
          state.addMessage(
            connectionId,
            'system',
            `Text frame too large to send (${message.length} characters; desktop limit is ${WS_IPC_MAX_MESSAGE_LENGTH})`
          );
          return false;
        }
        const { secretVariables, json } = options;
        const deferred = secretVariables ? { secretVariables, ...(json ? { json } : {}) } : {};
        reportRefusedSend(connectionId, api.websocket.send({ connectionId, message, ...deferred }));
        state.addMessage(connectionId, 'sent', options.display ?? message, 'text');
      }
      return true;
    }

    const ws = this.connections.get(connectionId);
    // Only main can resolve a secret token: never send one literally from here.
    if (ws && ws.readyState === WebSocket.OPEN && !options.secretVariables) {
      ws.send(message);

      const state = useWebSocketStore.getState();
      if (message instanceof ArrayBuffer) {
        const hexString = this.arrayBufferToHex(message);
        state.addMessage(connectionId, 'sent', options.display ?? hexString, 'binary', message);
      } else {
        state.addMessage(connectionId, 'sent', options.display ?? message, 'text');
      }
      return true;
    }
    return false;
  }

  /** Send a Ping control frame (#919). Desktop only — browsers expose no ping API. */
  ping(connectionId: string, payload: string): boolean {
    if (!this.electronConnections.has(connectionId)) {
      useWebSocketStore.getState().addMessage(connectionId, 'system', WEB_PING_UNSUPPORTED);
      return false;
    }
    return sendElectronPing(connectionId, payload, getElectronAPI());
  }

  getConnection(connectionId: string): WebSocket | undefined {
    return this.connections.get(connectionId);
  }

  isConnected(connectionId: string): boolean {
    if (this.electronConnections.has(connectionId)) {
      return useWebSocketStore.getState().connections[connectionId]?.status === 'connected';
    }
    const ws = this.connections.get(connectionId);
    return ws?.readyState === WebSocket.OPEN;
  }

  private connectViaElectron(connectionId: string, args: ConnectArgs, isReconnect: boolean): void {
    const { url, displayUrl, headers = {}, protocols, auth, secretVariables } = args;
    const store = useWebSocketStore.getState();
    const api = getElectronAPI();
    if (!api?.websocket) {
      store.addMessage(connectionId, 'system', 'Electron WebSocket API not available');
      store.updateConnectionStatus(connectionId, 'disconnected');
      return;
    }

    store.updateConnectionStatus(connectionId, 'connecting');
    if (!isReconnect) store.setReconnectAttempts(connectionId, 0);

    // Electron-managed from the start (not from ws:open) so a Disconnect during
    // the handshake reaches main; the token drops events of stale attempts.
    const attempt = Symbol(connectionId);
    this.electronConnections.add(connectionId);
    this.electronAttempts.set(connectionId, attempt);
    const isLive = () => this.electronAttempts.get(connectionId) === attempt;
    // Frames the previous socket sent before main processed its disconnect are
    // still queued on this id's channel when a fast reconnect rebinds it. Main
    // emits this attempt's `open` before any of its frames, so anything that
    // arrives earlier belongs to the old socket.
    let opened = false;
    // The server answered the handshake with a status a retry won't change.
    let refused = false;

    wsChannels.bind(connectionId, {
      open: (payload) => {
        // #923: main forwards the negotiated subprotocol + extensions.
        const open = (payload ?? {}) as { protocol?: string; extensions?: string };
        if (!isLive()) return;
        opened = true;
        this.handleOpen(connectionId, displayUrl, open.protocol, open.extensions);
      },
      message: (payload) => {
        if (!isLive() || !opened) return;
        const msg = payload as { type: 'text' | 'binary'; data: string };
        const s = useWebSocketStore.getState();
        if (msg.type === 'binary') {
          let buf: ArrayBuffer;
          try {
            buf = decodeWsBinaryFrame(msg.data).buffer;
          } catch {
            s.addMessage(connectionId, 'system', 'Received a malformed binary frame payload');
            return;
          }
          bufferReceivedMessage(connectionId, {
            type: 'received',
            content: this.arrayBufferToHex(buf),
            dataType: 'binary',
            binaryData: buf,
          });
        } else {
          bufferReceivedMessage(connectionId, {
            type: 'received',
            content: msg.data,
            dataType: 'text',
          });
        }
      },
      error: (payload) => {
        if (!isLive()) return;
        const err = payload as { message: string; final?: boolean };
        refused ||= err.final === true;
        useWebSocketStore.getState().addMessage(connectionId, 'system', `Error: ${err.message}`);
      },
      close: (payload) => {
        if (!isLive()) return;
        const ev = payload as { code: number; reason: string };
        this.releaseElectron(connectionId);
        this.handleClose(connectionId, ev.code, ev.reason, { refused });
      },
    });
    attachControlFrameListeners(connectionId, api);

    const fail = (errMsg: string) => {
      if (!isLive()) return;
      this.releaseElectron(connectionId);
      const s = useWebSocketStore.getState();
      s.addMessage(connectionId, 'system', `Failed to connect: ${errMsg}`);
      // A rejected first connect is final (policy/SSRF); a rejected reconnect
      // (e.g. transient DNS failure) continues the backoff loop like a 1006.
      if (isReconnect) this.handleClose(connectionId, 1006, '', { log: false });
      else {
        this.connectArgs.delete(connectionId);
        s.updateConnectionStatus(connectionId, 'disconnected');
      }
    };

    api.websocket
      .connect({
        connectionId,
        url,
        headers,
        ...(protocols !== undefined ? { protocols } : {}),
        ...(auth ? { auth } : {}),
        ...(secretVariables ? { secretVariables } : {}),
        // #923: desktop-only toggle; unset means the `ws` default (offered).
        ...(store.connections[connectionId]?.perMessageDeflate === false
          ? { perMessageDeflate: false }
          : {}),
      })
      .then((res) => {
        if (res && !res.success) fail(res.error ?? 'Connection failed');
      })
      .catch((err: unknown) => fail(ipcErrorMessage(err, 'Connection failed')));
  }

  private releaseElectron(connectionId: string): void {
    flushReceivedMessages(connectionId);
    this.electronConnections.delete(connectionId);
    this.electronAttempts.delete(connectionId);
    wsChannels.unbind(connectionId);
  }

  /**
   * Transport-agnostic open: status, counters and heartbeat for both paths,
   * plus the negotiated subprotocol / extensions (#923).
   */
  private handleOpen(
    connectionId: string,
    displayUrl: string,
    protocol: string | undefined,
    extensions: string | undefined
  ): void {
    const state = useWebSocketStore.getState();
    state.updateConnectionStatus(connectionId, 'connected');
    // Reset the retry budget only once the connection proves stable; a server
    // that accepts then immediately closes must still exhaust maxReconnectAttempts.
    this.clearStabilityTimer(connectionId);
    this.stabilityTimers.set(
      connectionId,
      setTimeout(() => {
        this.stabilityTimers.delete(connectionId);
        useWebSocketStore.getState().setReconnectAttempts(connectionId, 0);
      }, WebSocketManager.STABLE_OPEN_MS)
    );
    state.setLastConnectedAt(connectionId, Date.now());
    const negotiated = recordNegotiation(connectionId, protocol, extensions);
    state.addMessage(connectionId, 'system', `Connected to ${displayUrl}${negotiated}`);

    const conn = state.connections[connectionId];
    if (conn && conn.heartbeatInterval > 0) {
      this.startHeartbeat(connectionId, conn.heartbeatInterval, conn.heartbeatMessage);
    }
  }

  /**
   * Transport-agnostic unexpected close: reconnect per the connection's
   * settings or settle disconnected. User disconnects never get here — the
   * browser path nulls `onclose`, the IPC path removes its listeners first.
   */
  private handleClose(
    connectionId: string,
    code: number,
    reason: string,
    { log = true, refused = false }: { log?: boolean; refused?: boolean } = {}
  ): void {
    this.stopHeartbeat(connectionId);
    this.clearStabilityTimer(connectionId);
    clearPingRtt(connectionId);
    const state = useWebSocketStore.getState();
    const connection = state.connections[connectionId];
    if (log) {
      state.addMessage(
        connectionId,
        'system',
        `Connection closed (code: ${code}, reason: ${reason || 'No reason provided'})`
      );
    }
    const terminal = refused || WebSocketManager.isTerminalCloseCode(code);
    if (terminal && connection?.autoReconnect) {
      state.addMessage(
        connectionId,
        'system',
        refused
          ? 'Not reconnecting: the server refused the handshake, and a retry gets the same answer'
          : `Not reconnecting: close code ${code} is a policy/client error that retrying cannot fix`
      );
    }
    if (
      connection?.autoReconnect &&
      !terminal &&
      code !== 1000 && // Normal closure
      code !== 1001 && // Going away
      connection.reconnectAttempts < connection.maxReconnectAttempts
    ) {
      this.scheduleReconnect(connectionId);
    } else {
      // Terminal: nothing will replay the resolved url/headers (may hold credentials).
      this.connectArgs.delete(connectionId);
      state.updateConnectionStatus(connectionId, 'disconnected');
    }
  }

  /** Sends a heartbeat over whichever transport owns the connection. */
  private sendHeartbeat(connectionId: string, message: string): boolean {
    if (this.electronConnections.has(connectionId)) {
      const api = getElectronAPI();
      if (!api?.websocket || !this.isConnected(connectionId)) return false;
      // A rejected IPC send means the bridge is gone; stop instead of leaking rejections.
      api.websocket.send({ connectionId, message }).catch(() => this.stopHeartbeat(connectionId));
      return true;
    }
    const ws = this.connections.get(connectionId);
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(message);
    return true;
  }

  private startHeartbeat(connectionId: string, interval: number, message: string): void {
    this.stopHeartbeat(connectionId);
    const id = setInterval(() => {
      if (!this.sendHeartbeat(connectionId, message)) this.stopHeartbeat(connectionId);
    }, interval);
    this.heartbeatIntervals.set(connectionId, id);
  }

  private stopHeartbeat(connectionId: string): void {
    const id = this.heartbeatIntervals.get(connectionId);
    if (id !== undefined) {
      clearInterval(id);
      this.heartbeatIntervals.delete(connectionId);
    }
  }

  private scheduleReconnect(connectionId: string): void {
    const state = useWebSocketStore.getState();
    const connection = state.connections[connectionId];
    if (!connection) return;

    const attempts = connection.reconnectAttempts + 1;
    state.setReconnectAttempts(connectionId, attempts);
    state.updateConnectionStatus(connectionId, 'reconnecting');

    // Exponential backoff with jitter
    const baseDelay = connection.reconnectDelay;
    const delay = Math.min(
      baseDelay * 2 ** (attempts - 1) + Math.random() * 1000,
      30000 // Max 30 seconds
    );

    state.addMessage(
      connectionId,
      'system',
      `Reconnecting in ${Math.round(delay / 1000)}s (attempt ${attempts}/${connection.maxReconnectAttempts})`
    );

    const reopen = (args: ConnectArgs | undefined) => {
      this.reconnectTimeouts.delete(connectionId);
      const state = useWebSocketStore.getState();
      if (!state.connections[connectionId]) return;
      if (args) {
        this.open(connectionId, args, true);
      } else {
        // Nothing left to replay — never leave the UI stuck on 'reconnecting'.
        state.updateConnectionStatus(connectionId, 'disconnected');
      }
    };
    const timeout = setTimeout(() => {
      // Replay the original (already variable-resolved) url, protocols and
      // headers — desktop handshake headers must survive a reconnect.
      const args = this.connectArgs.get(connectionId);
      if (!args?.renew) return reopen(args);
      void args.renew().then((renewed) => {
        // Disconnected, or connected again, while the login was renewed.
        if (this.reconnectTimeouts.get(connectionId) === timeout) reopen({ ...args, ...renewed });
      });
    }, delay);

    this.reconnectTimeouts.set(connectionId, timeout);
  }

  private arrayBufferToHex(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(' ');
  }

  /**
   * Parse a whitespace-separated hex string (the binary compose format) into an
   * ArrayBuffer for sending. Each token may carry an optional `0x`/`0X` prefix.
   * Throws on any token that is not whole hex bytes (e.g. `zz`, `123`) so
   * nothing malformed is ever sent (#912).
   */
  hexToArrayBuffer(hex: string): ArrayBuffer {
    // Shared with `restura run` so the CLI sends exactly what the app sends.
    return parseHexBytes(hex).buffer;
  }

  cleanup(): void {
    // Browser sockets, Electron-managed connections and connections waiting on
    // a reconnect timer all need tearing down — not only browser sockets.
    const ids = new Set<string>([
      ...this.connections.keys(),
      ...this.electronConnections,
      ...this.reconnectTimeouts.keys(),
    ]);
    for (const connectionId of ids) {
      this.disconnect(connectionId);
    }
  }

  updateHeartbeat(connectionId: string, interval: number, message: string): void {
    this.stopHeartbeat(connectionId);
    if (interval > 0 && this.isConnected(connectionId)) {
      this.startHeartbeat(connectionId, interval, message);
    }
  }
}

export const websocketManager = new WebSocketManager();
// Lets the websocket registry entry tear down a closing tab's connection (see
// `withConnectionManager`) without importing this module.
bindConnectionManager('websocket', websocketManager);
