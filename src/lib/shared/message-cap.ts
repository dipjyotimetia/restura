/**
 * Cap retained connection messages to a fixed window. Both WebSocket and
 * Kafka stores keep a rolling buffer; sharing this constant prevents drift
 * and lets `capMessages` do the slice + append in one allocation instead of
 * the naive `[...prev, next].slice(-N)` pattern (which copies the full array
 * twice on every message — a hot-path cost under high inbound throughput).
 */
export const MAX_MESSAGES_PER_CONNECTION = 1000;

/**
 * Append `next` to `prev`, keeping the most recent `max` entries. Always
 * returns a new array (so Zustand sees a fresh reference and notifies
 * subscribers). When the cap is reached, only one allocation happens — a
 * tail-slice of size `max - 1` followed by a single push.
 */
export function capMessages<T>(
  prev: readonly T[],
  next: T,
  max: number = MAX_MESSAGES_PER_CONNECTION
): T[] {
  if (prev.length < max) {
    return [...prev, next];
  }
  const trimmed = prev.slice(prev.length - (max - 1));
  trimmed.push(next);
  return trimmed;
}

/**
 * How many entries a cap of `max` evicts when `added` entries join a log of
 * `prevLength`. Stores accumulate it so logs can say "N older dropped".
 */
export function droppedByCap(
  prevLength: number,
  added: number,
  max: number = MAX_MESSAGES_PER_CONNECTION
): number {
  return Math.max(0, prevLength + added - max);
}

/** A connection that keeps a capped message log (Kafka, MQTT). */
export interface CappedMessageLog<T> {
  messages: T[];
  /** Entries evicted by the cap so far (logs say "N older dropped"). */
  droppedCount?: number;
}

/**
 * Append `built` to one connection's log in a `connections` map, keeping the
 * most recent `max` entries and accumulating `droppedCount`. Returns the new
 * map, or `null` when the connection is unknown or nothing was added (the
 * caller then returns its state unchanged). A single entry takes the
 * one-allocation `capMessages` path; a batch concatenates and slices once.
 */
export function appendToConnectionLog<T, C extends CappedMessageLog<T>>(
  connections: Record<string, C>,
  connectionId: string,
  built: readonly T[],
  max: number = MAX_MESSAGES_PER_CONNECTION
): Record<string, C> | null {
  const conn = connections[connectionId];
  if (!conn || built.length === 0) return null;
  const dropped = droppedByCap(conn.messages.length, built.length, max);
  const messages =
    built.length === 1
      ? capMessages(conn.messages, built[0] as T, max)
      : conn.messages.concat(built).slice(dropped);
  return {
    ...connections,
    [connectionId]: { ...conn, messages, droppedCount: (conn.droppedCount ?? 0) + dropped },
  };
}

/** A per-connection listener registry (e.g. "log cleared", "about to append"). */
export interface ConnectionListeners {
  /** Register a listener; returns its unsubscribe. */
  subscribe: (listener: (connectionId: string) => void) => () => void;
  notify: (connectionId: string) => void;
}

export function createConnectionListeners(): ConnectionListeners {
  const listeners = new Set<(connectionId: string) => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify: (connectionId) => {
      for (const listener of listeners) listener(connectionId);
    },
  };
}
