import { redactUrlCredentialsForStorage } from '@shared/collections/postman/text-redaction';
import { PROXY_STREAM_MARKER_HEADER } from '@shared/protocol/proxy-limits';
import type { ProxyRequestBody } from '@shared/protocol/proxy-schema';
import {
  isReconnectableSseResponse,
  notAnEventStream,
  quoteSseAnswer,
  SSE_ANSWER_QUOTE_CHARS,
} from '@shared/protocol/sse-parser';
import { readSseErrorBody } from '@shared/protocol/sse-run';
import { bufferSseEvent, flushSseEvents, useSseStore } from '@/features/sse/store/useSseStore';
import { bindConnectionManager } from '@/lib/shared/connection-lifecycle';
import { ipcErrorMessage } from '@/lib/shared/ipcErrorMessage';
import { getElectronAPI, isElectron } from '@/lib/shared/platform';
import { createChannelBinder } from '@/lib/shared/streaming/channelBinding';
import {
  connectionChannels,
  createSseDesktopAdapter,
} from '@/lib/shared/streaming/desktopStreamAdapter';
import { openStreamSession } from '@/lib/shared/streaming/streamSession';
import { executeProxiedStreamingRequest } from '@/lib/shared/transport';
import { EVENT_PREFIX } from '../../../../electron/shared/channels';
import type { SseClosePayload } from '../../../../electron/types/api/protocols';
import { type ParsedSseEvent, SseParser } from './sseParser';

/**
 * Wire spec for opening an SSE stream through the streaming proxy. Shared by
 * this manager and the store-free `sseStartStream` (`src/features/sse/protocol.ts`)
 * so the streaming shape is defined once. The orchestrator-side timeout is
 * disabled: the caller controls the stream's lifetime with its AbortController.
 */
export function buildSseStreamSpec(
  url: string,
  headers: Record<string, string>,
  stripOnOriginChange: readonly string[] = []
): ProxyRequestBody {
  return {
    method: 'GET',
    url,
    headers,
    streamingMode: true,
    timeout: 0,
    ...(stripOnOriginChange.length > 0
      ? { redirectPolicy: { stripOnOriginChange: [...stripOnOriginChange] } }
      : {}),
  };
}

/**
 * The `sse:*` channels of a connection, cleared by connection id rather than by
 * session: a retry or `disconnect()` has to clear whatever an earlier attempt
 * left on the same id.
 */
const sseChannels = createChannelBinder({
  bridge: () => getElectronAPI()?.sse,
  channels: (id) => connectionChannels(EVENT_PREFIX.sse, id),
});

/**
 * A 502/503/504 the Worker generated itself (upstream unreachable / timed
 * out — no stream marker) is a network error, which WHATWG §9.2.3 retries,
 * matching Electron where the same failure closes non-fatally. An upstream's
 * own non-2xx carries the marker and still fails the connection.
 */
function isProxyTransportFailure(response: Response): boolean {
  return (
    response.headers.get(PROXY_STREAM_MARKER_HEADER) === null &&
    (response.status === 502 || response.status === 503 || response.status === 504)
  );
}

/** What is read of a refusal's body before the log shows it. */
const ERROR_ANSWER_LIMITS = { maxBytes: 64 * 1024, timeoutMs: 5000 };

/** How one connect attempt ended — `fatal` per WHATWG "fail the connection". */
interface AttemptEnd {
  message: string;
  fatal: boolean;
}

/** One attempt (initial connect or reconnect); stale callbacks compare against the session's. */
interface Attempt {
  ended: boolean;
}

/**
 * A user-initiated stream and its automatic reconnects (WHATWG §9.2.3), alive
 * from `connect()` until `disconnect()` or a final, non-retried end.
 */
interface SseSession {
  url: string;
  /** `url` as the log shows it, secrets masked. */
  displayUrl: string;
  /** User headers, without `Last-Event-ID` (recomputed per attempt). */
  headers: Record<string, string>;
  reconnectOnResume: boolean;
  /** Auth-added header names, removed on a redirect to another origin. */
  stripOnOriginChange: string[];
  autoReconnect: boolean;
  /** Reconnection time in ms — the store default until the server sends `retry:`. */
  retryMs: number;
  /**
   * Reconnects scheduled since a stream last delivered an event (capped by
   * `maxReconnectAttempts`). Reset on the first event, not on open, so an
   * upstream that accepts and immediately closes can't loop forever.
   */
  failures: number;
  /** A stream opened in this session — arms auto-reconnect for connect-phase failures too. */
  opened: boolean;
  attempt: Attempt;
  timer?: ReturnType<typeof setTimeout>;
}

// Singleton SSE manager. Desktop → `sse:connect` IPC. Web → proxied
// stream via `/api/proxy`. Native EventSource and direct fetch are
// intentionally absent — they bypassed the Worker's SSRF / header / auth
// guards.
class SseManager {
  /** AbortControllers for proxied web connections — abort closes the fetch stream. */
  private webConnections = new Map<string, AbortController>();
  /** Electron-managed connections — no local socket; teardown via IPC. */
  private electronConnections = new Set<string>();
  private sessions = new Map<string, SseSession>();

  private static DEFAULT_CONNECTION_TIMEOUT = 30000;

  private validateUrl(url: string): { valid: boolean; error?: string } {
    if (!url?.trim()) return { valid: false, error: 'URL is required' };
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return {
          valid: false,
          error: `Invalid protocol "${parsed.protocol}". URL must start with http:// or https://`,
        };
      }
      return { valid: true };
    } catch {
      return { valid: false, error: 'Invalid URL format' };
    }
  }

  /**
   * `options` come from the tab's `SseRequest` (request config is not kept in
   * `useSseStore`); both default to true.
   */
  connect(
    connectionId: string,
    url: string,
    headers?: Record<string, string>,
    options: {
      reconnectOnResume?: boolean;
      autoReconnect?: boolean;
      stripOnOriginChange?: string[];
      /** The URL to show in the log; defaults to `url` without its credentials. */
      displayUrl?: string;
    } = {}
  ): void {
    this.disconnect(connectionId);

    const store = useSseStore.getState();
    const validation = this.validateUrl(url);
    if (!validation.valid) {
      store.appendSystem(connectionId, `Connection failed: ${validation.error}`);
      store.updateConnectionStatus(connectionId, 'disconnected');
      return;
    }

    store.updateConnectionStatus(connectionId, 'connecting');
    store.setReconnectAttempts(connectionId, 0);
    // A user-initiated connect starts a new stream: Last-Event-ID resumes only
    // the automatic reconnects of this session, never a cursor from an earlier
    // one (which may have been for another URL).
    store.setLastEventId(connectionId, undefined);

    const session: SseSession = {
      url,
      displayUrl: options.displayUrl ?? redactUrlCredentialsForStorage(url),
      headers: { ...(headers ?? {}) },
      reconnectOnResume: options.reconnectOnResume ?? true,
      stripOnOriginChange: options.stripOnOriginChange ?? [],
      autoReconnect: options.autoReconnect ?? true,
      retryMs: store.connections[connectionId]?.reconnectDelay ?? 1000,
      failures: 0,
      opened: false,
      attempt: { ended: false },
    };
    this.sessions.set(connectionId, session);
    this.openAttempt(connectionId, session);
  }

  disconnect(connectionId: string): void {
    // Land events that arrived before the teardown.
    flushSseEvents(connectionId);
    const session = this.sessions.get(connectionId);
    if (session) {
      // Cancels a pending reconnect and orphans the in-flight attempt.
      clearTimeout(session.timer);
      session.attempt.ended = true;
      this.sessions.delete(connectionId);
    }

    if (this.electronConnections.has(connectionId)) {
      getElectronAPI()?.sse?.disconnect({ connectionId });
      // On web the aborted read reports itself ("Stream aborted").
      const s = useSseStore.getState();
      if (s.connections[connectionId]?.status === 'connected') {
        s.appendSystem(connectionId, 'Disconnected');
      }
      this.electronConnections.delete(connectionId);
      sseChannels.unbind(connectionId);
    }

    const ac = this.webConnections.get(connectionId);
    if (ac) {
      ac.abort();
      this.webConnections.delete(connectionId);
    }

    if (session) {
      const s = useSseStore.getState();
      s.updateConnectionStatus(connectionId, 'disconnected');
      s.setReconnectAttempts(connectionId, 0);
    }
  }

  isConnected(connectionId: string): boolean {
    if (this.electronConnections.has(connectionId)) {
      return useSseStore.getState().connections[connectionId]?.status === 'connected';
    }
    return this.webConnections.has(connectionId);
  }

  cleanup(): void {
    const ids = new Set([
      ...this.webConnections.keys(),
      ...this.electronConnections,
      ...this.sessions.keys(),
    ]);
    for (const id of ids) this.disconnect(id);
  }

  // ---------------------------------------------------------------- private

  private openAttempt(connectionId: string, session: SseSession): void {
    const attempt: Attempt = { ended: false };
    session.attempt = attempt;
    session.timer = undefined;

    // Resume from this session's last event ID (cleared by `connect()`); ""
    // (an empty `id:` reset) sends none.
    const lastEventId = useSseStore.getState().connections[connectionId]?.lastEventId;
    const headers: Record<string, string> = { ...session.headers };
    if (session.reconnectOnResume && lastEventId) headers['Last-Event-ID'] = lastEventId;

    if (isElectron()) {
      this.connectViaElectron(
        connectionId,
        session.url,
        headers,
        attempt,
        session.stripOnOriginChange
      );
      return;
    }
    void this.connectViaProxy(
      connectionId,
      session.url,
      headers,
      attempt,
      session.stripOnOriginChange
    );
  }

  private isCurrent(connectionId: string, attempt: Attempt): boolean {
    return !attempt.ended && this.sessions.get(connectionId)?.attempt === attempt;
  }

  private onOpened(connectionId: string, attempt: Attempt): void {
    const session = this.sessions.get(connectionId);
    if (!session || !this.isCurrent(connectionId, attempt)) return;
    session.opened = true;
    const s = useSseStore.getState();
    s.updateConnectionStatus(connectionId, 'connected');
    s.setLastConnectedAt(connectionId, Date.now());
    s.appendSystem(connectionId, `Connected to ${session.displayUrl}`);
  }

  private onEvent(connectionId: string, attempt: Attempt, e: ParsedSseEvent): void {
    if (!this.isCurrent(connectionId, attempt)) return;
    const session = this.sessions.get(connectionId);
    if (session) {
      session.failures = 0;
      if (e.retry !== undefined) session.retryMs = e.retry;
    }
    bufferSseEvent(connectionId, {
      event: e.event,
      data: e.data,
      ...(e.lastEventId !== undefined ? { lastEventId: e.lastEventId } : {}),
      ...(e.retry !== undefined ? { retry: e.retry } : {}),
    });
  }

  /**
   * Fold stream state that data-less blocks may have moved (`id:` heartbeats,
   * empty-id resets, bare `retry:`) into the session/store.
   */
  private syncStreamState(
    connectionId: string,
    attempt: Attempt,
    lastEventId: string | undefined,
    retry: number | undefined
  ): void {
    if (!this.isCurrent(connectionId, attempt)) return;
    const session = this.sessions.get(connectionId);
    if (session && retry !== undefined) session.retryMs = retry;
    const s = useSseStore.getState();
    if (lastEventId !== undefined && s.connections[connectionId]?.lastEventId !== lastEventId) {
      s.setLastEventId(connectionId, lastEventId);
    }
  }

  /**
   * Single exit for an attempt: reconnect after the reconnection time unless
   * the end was fatal, the user turned auto-reconnect off, the stream never
   * opened in this session, or the consecutive-attempt cap is spent.
   */
  private endAttempt(connectionId: string, attempt: Attempt, end: AttemptEnd): void {
    const session = this.sessions.get(connectionId);
    if (!session || !this.isCurrent(connectionId, attempt)) return;
    attempt.ended = true;

    const s = useSseStore.getState();
    s.appendSystem(connectionId, end.message);
    const conn = s.connections[connectionId];
    const max = conn?.maxReconnectAttempts ?? 5;
    if (!end.fatal && session.autoReconnect && session.opened && session.failures < max) {
      session.failures += 1;
      s.updateConnectionStatus(connectionId, 'reconnecting');
      s.setReconnectAttempts(connectionId, (conn?.reconnectAttempts ?? 0) + 1);
      s.appendSystem(
        connectionId,
        `Reconnecting in ${session.retryMs} ms (attempt ${session.failures}/${max})`
      );
      session.timer = setTimeout(() => {
        if (this.sessions.get(connectionId) === session) this.openAttempt(connectionId, session);
      }, session.retryMs);
      return;
    }

    if (!end.fatal && session.autoReconnect && session.opened) {
      s.appendSystem(connectionId, `Gave up after ${max} reconnect attempts`);
    }
    this.sessions.delete(connectionId);
    s.updateConnectionStatus(connectionId, 'disconnected');
  }

  private async connectViaProxy(
    connectionId: string,
    url: string,
    headers: Record<string, string>,
    attempt: Attempt,
    stripOnOriginChange: string[]
  ): Promise<void> {
    const controller = new AbortController();
    this.webConnections.set(connectionId, controller);
    const release = () => {
      if (this.webConnections.get(connectionId) === controller) {
        this.webConnections.delete(connectionId);
      }
    };

    const timeoutId = setTimeout(() => {
      controller.abort();
    }, SseManager.DEFAULT_CONNECTION_TIMEOUT);
    // Set once the body is being read, so a parser / handler error can release it.
    let cancelRead: (() => void) | undefined;

    try {
      // signal goes through to fetch so abort during the request/connect
      // phase actually closes the socket — not just the body afterward.
      const response = await executeProxiedStreamingRequest(
        buildSseStreamSpec(url, { Accept: 'text/event-stream', ...headers }, stripOnOriginChange),
        { signal: controller.signal }
      );
      clearTimeout(timeoutId);

      if (!response.ok) {
        const text = await readSseErrorBody(response.body, ERROR_ANSWER_LIMITS).then(
          (read) => read.text,
          () => undefined
        );
        release();
        this.endAttempt(connectionId, attempt, {
          message: quoteSseAnswer(`HTTP ${response.status} ${response.statusText}`.trim(), text),
          fatal: !isProxyTransportFailure(response),
        });
        return;
      }
      if (!response.body) {
        release();
        // 204 is the SSE spec's "stop reconnecting" signal: fatal, but not an error body.
        this.endAttempt(connectionId, attempt, {
          message:
            response.status === 204
              ? 'HTTP 204 No Content (server asked the client not to reconnect)'
              : 'No response body',
          fatal: true,
        });
        return;
      }

      // 204 / wrong Content-Type: still shown, but never auto-reconnected.
      const contentType = response.headers.get('content-type');
      const reconnectable = isReconnectableSseResponse(response.status, contentType);
      let events = 0;
      let start = '';
      this.onOpened(connectionId, attempt);

      const decoder = new TextDecoder();
      const parser = new SseParser();
      const reader = response.body.getReader();
      cancelRead = () => {
        try {
          void reader.cancel().catch(() => {});
        } catch {
          // Reader already released or has no cancel.
        }
      };
      const onEvent = (e: ParsedSseEvent) => {
        events += 1;
        this.onEvent(connectionId, attempt, e);
      };
      const sync = () =>
        this.syncStreamState(
          connectionId,
          attempt,
          parser.getLastEventId(),
          parser.getReconnectionTime()
        );

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (!reconnectable && start.length <= SSE_ANSWER_QUOTE_CHARS) start += text;
        parser.feed(text, onEvent);
        sync();
      }
      parser.feed(decoder.decode(), onEvent);
      sync();

      release();
      const wrong = notAnEventStream(contentType, events === 0 ? start : undefined);
      this.endAttempt(connectionId, attempt, {
        message: wrong ? `Stream closed: ${wrong}` : 'Stream closed',
        fatal: !reconnectable,
      });
    } catch (error) {
      clearTimeout(timeoutId);
      release();
      const aborted = controller.signal.aborted;
      if (!aborted) {
        // A parser error (oversized event) or a throwing handler leaves the
        // response open: close it before any reconnect opens another one.
        cancelRead?.();
        controller.abort();
      }
      if (!this.isCurrent(connectionId, attempt)) {
        // User disconnect / superseding connect: they own the status.
        if (aborted) {
          useSseStore.getState().appendSystem(connectionId, 'Stream aborted');
        }
        return;
      }
      this.endAttempt(connectionId, attempt, {
        message: aborted
          ? 'Stream aborted: connection timed out'
          : `Stream error: ${error instanceof Error ? error.message : 'Unknown'}`,
        fatal: false,
      });
    }
  }

  private connectViaElectron(
    connectionId: string,
    url: string,
    headers: Record<string, string>,
    attempt: Attempt,
    stripOnOriginChange: string[]
  ): void {
    const api = getElectronAPI();
    if (!api?.sse) {
      this.endAttempt(connectionId, attempt, {
        message: 'Electron SSE API not available',
        fatal: true,
      });
      return;
    }

    // Always clear any prior listeners for this id before re-registering — otherwise
    // a retry after a failed connect leaves stale handlers that fire on the next event.
    sseChannels.unbind(connectionId);
    // Tracked from the start so a disconnect while still connecting reaches main.
    this.electronConnections.add(connectionId);

    const finish = (end: AttemptEnd) => {
      if (!this.isCurrent(connectionId, attempt)) return;
      this.electronConnections.delete(connectionId);
      session.dispose();
      this.endAttempt(connectionId, attempt, end);
    };

    // An attempt that fails before it opens is reported by the connect reply,
    // which has the answer's status and body; its events would only repeat it.
    let opened = false;
    const session = openStreamSession(
      createSseDesktopAdapter(api.sse, {
        connectionId,
        url,
        headers,
        ...(stripOnOriginChange.length > 0 ? { stripOnOriginChange } : {}),
      }),
      {
        listeners: {
          open: () => {
            opened = true;
            this.onOpened(connectionId, attempt);
          },
          event: (payload) => {
            this.onEvent(connectionId, attempt, payload as ParsedSseEvent);
          },
          error: (payload) => {
            if (!opened || !this.isCurrent(connectionId, attempt)) return;
            const err = payload as { message: string };
            useSseStore.getState().appendSystem(connectionId, `Error: ${err.message}`);
          },
          close: (payload) => {
            if (!opened) return;
            const ev = payload as Partial<SseClosePayload>;
            this.syncStreamState(connectionId, attempt, ev.lastEventId, ev.retry);
            finish({
              message: `Stream closed${ev.reason ? `: ${ev.reason}` : ''}`,
              fatal: ev.fatal === true,
            });
          },
        },
      }
    );

    // On the first attempt a failed connect (refused, rejected by a policy, DNS)
    // is not retried. On an automatic reconnect the stream
    // already worked in this session, so treat it as a network error (WHATWG
    // §9.2.3) and keep retrying within the attempt cap — e.g. a DNS lookup
    // that fails while a laptop wakes — matching web SSE and desktop WebSocket.
    const isReconnect = this.sessions.get(connectionId)?.opened === true;
    session
      .connect()
      .then((res) => {
        if (!res.success) {
          finish({
            message: quoteSseAnswer(
              `Failed to connect: ${(res.error ?? 'unknown error').trim()}`,
              res.body
            ),
            // An HTTP answer that is no stream fails the connection for good (§9.2.3).
            fatal: !isReconnect || res.status !== undefined,
          });
        }
      })
      .catch((err: unknown) => {
        const msg = ipcErrorMessage(err, 'Connection failed');
        finish({ message: `Failed to connect: ${msg}`, fatal: true });
      });
  }
}

export const sseManager = new SseManager();
// Lets the sse registry entry tear down a closing tab's connection (see
// `withConnectionManager`) without importing this module.
bindConnectionManager('sse', sseManager);
