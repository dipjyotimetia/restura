/**
 * Per-connection listener registries for the capped-log streaming stores
 * (Kafka, MQTT): e.g. "log cleared" or "about to append", keyed by connection id.
 */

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
