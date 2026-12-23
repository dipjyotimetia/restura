import { ipcErrorMessage } from '@/lib/shared/ipcErrorMessage';
import { type ChannelBinder, createChannelBinder, type EventBridge } from './channelBinding';
import { CoalescingBuffer } from './coalescingBuffer';

/**
 * The renderer half of a Session's bookkeeping, shared by the Kafka, MQTT and
 * Socket.IO managers: the counterpart of `electron/main/ipc/stream-registry.ts`.
 * Before this, each manager hand-rolled the same four things and they drifted:
 *
 *   1. per-connection attempt tokens, so a late connect (or subscribe) result
 *      never touches a newer attempt or a disconnect that came after it,
 *   2. a coalescing inbound buffer (one store update per tick), dropped when the
 *      log is cleared and flushed before a sent/system row is appended,
 *   3. channel binders that drain that buffer before they detach, so the last
 *      interval of inbound items isn't lost on disconnect,
 *   4. the Desktop connect and disconnect sequences: status → resolve secrets
 *      as handles → bind → dial → settle, and "a rejected disconnect IPC still
 *      unbinds and shows disconnected".
 *
 * Like StreamRegistry it deliberately does NOT own protocol policy: what is
 * resolved and sent, how a message is logged, and reconnect handling (mqtt.js
 * and socket.io-client retry on their own; how a drop becomes "reconnecting"
 * differs per Protocol) stay in the manager. The manager plugs in through the
 * option and step callbacks.
 */

/** One connect (or subscribe) attempt. Stale once a newer attempt begins or the id is invalidated. */
export interface AttemptToken {
  readonly connectionId: string;
  isCurrent: () => boolean;
}

/** Per-connection attempt counters. A manager with two independent flows (Kafka connect and subscribe) keeps one per flow. */
export class AttemptTokens {
  private readonly counters = new Map<string, number>();

  /** Start a new attempt for this id; every earlier token for it goes stale. */
  begin(connectionId: string): AttemptToken {
    const n = this.next(connectionId);
    return { connectionId, isCurrent: () => this.counters.get(connectionId) === n };
  }

  /** Make every outstanding token for this id stale (an explicit disconnect). */
  invalidate(connectionId: string): void {
    this.next(connectionId);
  }

  private next(connectionId: string): number {
    const n = (this.counters.get(connectionId) ?? 0) + 1;
    this.counters.set(connectionId, n);
    return n;
  }
}

export type SessionResult = { ok: true } | { ok: false; error: string };

export const SUPERSEDED_CONNECT_ERROR = 'Connection attempt was superseded.';

export interface SessionLifecycleOptions<In> {
  /** Deliver one batch of buffered inbound items to the store. */
  sink: (connectionId: string, batch: In[]) => void;
  flushIntervalMs: number;
  /** Keep only the newest N buffered items between flushes. */
  maxBuffered?: number | undefined;
  /** Count the items `maxBuffered` evicted. */
  onDrop?: ((connectionId: string, count: number) => void) | undefined;
  /** The store's "log cleared" hook: pending items are discarded with the log. */
  onMessagesCleared?: ((listener: (connectionId: string) => void) => unknown) | undefined;
  /** The store's "about to append a row" hook: pending items land first. */
  onBeforeAppend?: ((listener: (connectionId: string) => void) => unknown) | undefined;
}

export interface SessionChannelOptions<K extends string> {
  bridge: () => EventBridge | null | undefined;
  channels: (connectionId: string) => Record<K, string>;
  /** Flush the inbound buffer before every detach. Default true. */
  drainOnUnbind?: boolean;
}

/** A Desktop IPC call's settled result. */
export interface IpcConnectResult {
  success: boolean;
  error?: string | undefined;
}

/**
 * The protocol-specific pieces of {@link SessionLifecycle.connectDesktop}. Every
 * callback runs only while the attempt is current.
 */
export interface DesktopConnectSteps<P> {
  connectionId: string;
  setStatus: (status: 'connecting' | 'disconnected') => void;
  /** Log a failure as a system row in the connection's log. */
  logError: (message: string) => void;
  /** Build the connect payload, secrets as handles. `null` means required material is missing. */
  resolve: () => Promise<P | null>;
  /** Fallback message when `resolve` throws something that is not an Error. */
  resolveError: string;
  /** Logged when `resolve` returns null. */
  missingError: string;
  /** Bind the connection's listeners; a rebind replaces, never stacks. */
  bind: () => void;
  /** Detach what `bind` attached, after a failed dial. */
  unbind: () => void;
  dial: (payload: P) => Promise<IpcConnectResult>;
  /** Fallback message when the dial fails without one. */
  dialError: string;
  /** The dial succeeded and the attempt is still current. */
  onConnected?: (() => void) | undefined;
}

export class SessionLifecycle<In> {
  /** Connect attempt tokens; `connectDesktop` begins one and `disconnectDesktop` invalidates them. */
  readonly attempts = new AttemptTokens();
  private readonly inbound: CoalescingBuffer<In>;

  constructor(options: SessionLifecycleOptions<In>) {
    this.inbound = new CoalescingBuffer<In>(options.sink, {
      intervalMs: options.flushIntervalMs,
      maxBuffered: options.maxBuffered,
      onDrop: options.onDrop,
    });
    options.onMessagesCleared?.((id) => this.inbound.discard(id));
    options.onBeforeAppend?.((id) => this.inbound.flush(id));
  }

  /** Buffer one inbound item for the next flush. */
  push(connectionId: string, item: In): void {
    this.inbound.push(connectionId, item);
  }

  /** Deliver buffered inbound items now, in one store update. */
  flush(connectionId: string): void {
    this.inbound.flush(connectionId);
  }

  /** A binder over this Session's channels that drains the inbound buffer before it detaches. */
  channels<K extends string>({
    bridge,
    channels,
    drainOnUnbind = true,
  }: SessionChannelOptions<K>): ChannelBinder<K> {
    return createChannelBinder({
      bridge,
      channels,
      drain: drainOnUnbind ? (id) => this.inbound.flush(id) : undefined,
    });
  }

  /**
   * Run the Desktop connect sequence. A result from an attempt that a newer
   * connect or a disconnect superseded touches nothing and reports
   * {@link SUPERSEDED_CONNECT_ERROR}.
   */
  async connectDesktop<P>(steps: DesktopConnectSteps<P>): Promise<SessionResult> {
    const attempt = this.attempts.begin(steps.connectionId);
    const superseded = (): SessionResult => ({ ok: false, error: SUPERSEDED_CONNECT_ERROR });
    const fail = (message: string): SessionResult => {
      steps.setStatus('disconnected');
      steps.logError(message);
      return { ok: false, error: message };
    };
    steps.setStatus('connecting');

    let payload: P | null;
    try {
      payload = await steps.resolve();
    } catch (err) {
      if (!attempt.isCurrent()) return superseded();
      return fail(ipcErrorMessage(err, steps.resolveError));
    }
    if (!attempt.isCurrent()) return superseded();
    if (payload === null) return fail(steps.missingError);

    steps.bind();

    let result: IpcConnectResult;
    try {
      result = await steps.dial(payload);
    } catch (err) {
      if (!attempt.isCurrent()) return superseded();
      const failed = fail(ipcErrorMessage(err, steps.dialError));
      steps.unbind();
      return failed;
    }
    if (!attempt.isCurrent()) return superseded();
    if (!result.success) {
      const failed = fail(result.error ?? steps.dialError);
      steps.unbind();
      return failed;
    }
    steps.onConnected?.();
    return { ok: true };
  }

  /**
   * Run the Desktop disconnect sequence: invalidate in-flight connects, ask main
   * to disconnect, and settle locally even when that IPC rejects, so listeners
   * never stay bound and the UI never stays connected.
   */
  async disconnectDesktop(
    connectionId: string,
    steps: { disconnect: () => Promise<unknown>; settle: () => void }
  ): Promise<void> {
    this.attempts.invalidate(connectionId);
    try {
      await steps.disconnect();
    } finally {
      steps.settle();
    }
  }
}
