export interface ConnectionLifecycle {
  connectionIdForTab: (tabId: string) => string | undefined;
  disconnect: (connectionId: string) => void | Promise<void>;
  removeConnectionForTab: (tabId: string) => void;
  /** True while the tab's connection is open or (re)connecting — used to confirm before closing the tab. */
  isLive?: (tabId: string) => boolean;
}

/** Status values that mean a connection is open or actively (re)connecting. */
const LIVE_STATUSES: ReadonlySet<string> = new Set(['connecting', 'connected', 'reconnecting']);

/** Shared `isLive` predicate for status-string connection stores. */
export function isLiveStatus(status: string | undefined): boolean {
  return status !== undefined && LIVE_STATUSES.has(status);
}

/**
 * Coordinates runtime teardown with pure store cleanup without making a store
 * depend on its manager. Disconnect is best-effort because close events may
 * race with tab removal or application shutdown.
 */
export function cleanupConnectionLifecycle(tabId: string, lifecycle: ConnectionLifecycle): void {
  const connectionId = lifecycle.connectionIdForTab(tabId);
  if (!connectionId) return;

  try {
    void Promise.resolve(lifecycle.disconnect(connectionId)).catch(() => undefined);
  } catch {
    // Synchronous disconnect failures are also best-effort.
  } finally {
    lifecycle.removeConnectionForTab(tabId);
  }
}

/** Protocols whose tab connections are owned by a singleton connection manager. */
export type ConnectionManagerId = 'websocket' | 'socketio' | 'sse' | 'kafka' | 'mqtt';

const boundManagers = new Map<ConnectionManagerId, unknown>();

/**
 * Called by a connection manager module once it is evaluated, so the protocol
 * registry can reach the manager without importing it (keeping the manager
 * and its transport out of the entry chunk). A tab's connection can only be
 * open after its manager loaded, so a tab close finds it here and runs
 * synchronously, exactly as with a static import.
 */
export function bindConnectionManager(id: ConnectionManagerId, manager: unknown): void {
  const first = !boundManagers.has(id);
  boundManagers.set(id, manager);
  if (first) for (const listener of [...boundListeners]) listener(id);
}

const boundListeners = new Set<(id: ConnectionManagerId) => void>();

/**
 * Run `listener` once for each protocol whose connection manager has loaded
 * (now for those already bound, later for the rest). Lets session-wide
 * observers (history, #904) start only for protocols this session uses,
 * without pulling their stores into the entry chunk. Returns an unsubscribe.
 */
export function onConnectionManagerBound(listener: (id: ConnectionManagerId) => void): () => void {
  boundListeners.add(listener);
  for (const id of boundManagers.keys()) listener(id);
  return () => {
    boundListeners.delete(listener);
  };
}

/**
 * Run `fn` against the bound manager; before any bind, load the manager module
 * first (best-effort teardown of a connection nothing in this session opened).
 */
export function withConnectionManager<M>(
  id: ConnectionManagerId,
  load: () => Promise<M>,
  fn: (manager: M) => void | Promise<void>
): void | Promise<void> {
  const bound = boundManagers.get(id) as M | undefined;
  return bound !== undefined ? fn(bound) : load().then(fn);
}

/** The per-tab connection store shape shared by the connection protocols. */
interface TabConnectionStore {
  getState: () => {
    connectionByTabId: Record<string, string | undefined>;
    connections: Record<string, { status: string } | undefined>;
    cleanupConnectionForTab: (tabId: string) => void;
  };
}

/**
 * The `ConnectionLifecycle` of a protocol whose tab connections live in a
 * per-tab store (`connectionByTabId` → `connections[id].status`).
 */
export function tabStoreConnectionLifecycle(
  store: TabConnectionStore,
  disconnect: (connectionId: string) => void | Promise<void>
): ConnectionLifecycle {
  return {
    connectionIdForTab: (tabId) => store.getState().connectionByTabId[tabId],
    disconnect,
    removeConnectionForTab: (tabId) => store.getState().cleanupConnectionForTab(tabId),
    isLive: (tabId) => {
      const state = store.getState();
      const id = state.connectionByTabId[tabId];
      return isLiveStatus(id ? state.connections[id]?.status : undefined);
    },
  };
}
