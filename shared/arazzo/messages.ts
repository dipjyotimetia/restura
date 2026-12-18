/**
 * Message-step plumbing shared by every backend adapter: a bounded buffer that
 * a Kafka/MQTT/SSE consumer pushes into, and the correlation match.
 *
 * Subscriptions are opened when a workflow starts (before its first step), so
 * an event triggered by an earlier HTTP step cannot slip past a consumer that
 * joined late.
 */
import { evaluateRuntimeExpression } from './expression';

export interface ArazzoMessage {
  headers: Record<string, string>;
  payload: unknown;
}

export interface ArazzoSubscription {
  /** Resolves with the first buffered or future message that `match` accepts. */
  next(
    match: (message: ArazzoMessage) => boolean,
    timeoutMs: number,
    signal: AbortSignal
  ): Promise<ArazzoMessage>;
  close(): Promise<void>;
}

export const MAX_BUFFERED_MESSAGES = 1000;

/** Decodes a raw message value: JSON when it parses, otherwise the text. */
export function decodeMessagePayload(raw: string | Uint8Array | null | undefined): unknown {
  if (raw === null || raw === undefined) return null;
  const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
  const trimmed = text.trim();
  if (trimmed === '') return text;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return text;
  }
}

/** Encodes a payload for the wire: strings as-is, everything else as JSON. */
export function encodeMessagePayload(payload: unknown): string {
  return typeof payload === 'string' ? payload : JSON.stringify(payload ?? null);
}

export interface BufferedSubscription {
  subscription: ArazzoSubscription;
  push(message: ArazzoMessage): void;
  fail(error: Error): void;
}

/** A subscription backed by an in-memory buffer; `onClose` releases the consumer. */
export function createBufferedSubscription(
  onClose: () => Promise<void> | void
): BufferedSubscription {
  const buffer: ArazzoMessage[] = [];
  let failure: Error | undefined;
  let closed = false;
  const waiters = new Set<() => void>();
  const notify = () => {
    for (const waiter of [...waiters]) waiter();
  };
  return {
    push(message) {
      if (closed) return;
      // A ring: on a busy channel the oldest unmatched message is dropped, so
      // a correlated wait keeps working instead of failing for good.
      if (buffer.length >= MAX_BUFFERED_MESSAGES) buffer.shift();
      buffer.push(message);
      notify();
    },
    fail(error) {
      failure = error;
      notify();
    },
    subscription: {
      next(match, timeoutMs, signal) {
        return new Promise<ArazzoMessage>((resolve, reject) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const finish = (action: () => void) => {
            waiters.delete(check);
            if (timer !== undefined) clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            action();
          };
          const check = () => {
            const index = buffer.findIndex((message) => match(message));
            if (index !== -1) {
              const [message] = buffer.splice(index, 1);
              finish(() => resolve(message as ArazzoMessage));
            } else if (failure) {
              const error = failure;
              finish(() => reject(error));
            }
          };
          const onAbort = () =>
            finish(() =>
              reject(signal.reason instanceof Error ? signal.reason : new Error('Stopped.'))
            );
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
          timer = setTimeout(
            () =>
              finish(() =>
                reject(new Error(`No matching message arrived within ${timeoutMs} ms.`))
              ),
            timeoutMs
          );
          waiters.add(check);
          check();
        });
      },
      async close() {
        if (closed) return;
        closed = true;
        buffer.length = 0;
        await onClose();
      },
    },
  };
}

/** Reads the AsyncAPI correlation location (`$message.header#/x`, `$message.payload#/y`). */
export function readCorrelation(message: ArazzoMessage, location: string): unknown {
  const header = /^\$message\.header#\/(.+)$/.exec(location);
  if (header?.[1]) {
    const name = header[1].toLowerCase();
    return Object.entries(message.headers).find(([key]) => key.toLowerCase() === name)?.[1];
  }
  return evaluateRuntimeExpression(location, {
    message,
    inputs: {},
    outputs: {},
    steps: {},
    workflows: {},
    sourceDescriptions: {},
  });
}

/**
 * Waits for a subscription to open, but gives up when `signal` aborts (Stop or
 * the workflow timeout); a subscription that opens after that is closed.
 */
export function armSubscription(
  pending: Promise<ArazzoSubscription>,
  signal: AbortSignal
): Promise<ArazzoSubscription> {
  return new Promise<ArazzoSubscription>((resolve, reject) => {
    const onAbort = () => {
      void pending.then((late) => late.close()).catch(() => {});
      reject(signal.reason instanceof Error ? signal.reason : new Error('Stopped.'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(
      (subscription) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) void subscription.close();
        else resolve(subscription);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}
