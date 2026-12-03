/**
 * Write coordination for the Dexie persist adapters: the persistence freeze
 * (S-11), per-row write serialization (S-8) and cross-tab sync (S-3).
 * Split out of dexie-storage.ts; that module re-exports the public API.
 */

import { signalPeerChanged } from './storageEvents';

/**
 * Persistence freeze (S-11). Clear / Secure delete / Import rewrite Dexie out
 * from under live Zustand stores, which would otherwise re-persist their stale
 * state over the new rows before the page reloads. While frozen, every adapter
 * write is dropped. Module-level on purpose: it must outlive any component.
 */
let persistenceFrozen = false;

export function freezePersistence(): void {
  persistenceFrozen = true;
}

/** Lift the freeze (only needed when the destructive action failed and the app keeps running). */
export function unfreezePersistence(): void {
  persistenceFrozen = false;
}

export function isPersistenceFrozen(): boolean {
  return persistenceFrozen;
}

/**
 * Per-(table,name) write serialization (S-8). Each write encrypts then puts, so
 * two concurrent writes could land out of order and an older snapshot could
 * overwrite a newer one. At most one write per name is in flight; while it runs,
 * only the NEWEST pending snapshot is kept (superseded ones are dropped, their
 * callers resolve when the newest lands). `doWrite` must not throw.
 */
interface QueuedWrite<V> {
  value: V;
  waiters: Array<() => void>;
}
const writeQueues = new Map<string, { running: boolean; queued: QueuedWrite<never> | null }>();

export async function serializedWrite<V>(
  key: string,
  value: V,
  doWrite: (v: V) => Promise<void>
): Promise<void> {
  let st = writeQueues.get(key);
  if (!st) {
    st = { running: false, queued: null };
    writeQueues.set(key, st);
  }
  const state = st;
  if (state.running) {
    return new Promise<void>((resolve) => {
      const waiters = state.queued?.waiters ?? [];
      waiters.push(resolve);
      state.queued = { value: value as never, waiters };
    });
  }
  state.running = true;
  let waiting: Array<() => void> = [];
  try {
    await doWrite(value);
    for (let next = state.queued; next; next = state.queued) {
      state.queued = null;
      waiting = next.waiters;
      await doWrite(next.value as V);
      for (const w of waiting) w();
      waiting = [];
    }
  } finally {
    state.running = false;
    const stranded = state.queued;
    state.queued = null;
    writeQueues.delete(key);
    for (const w of waiting) w();
    for (const w of stranded?.waiters ?? []) w();
  }
}

/**
 * Cross-context coordination (S-3). Every persisted store is ONE row written
 * whole, so two tabs overwrite each other. After each write we tell peers via
 * BroadcastChannel. A peer either rehydrates the store (if it registered a
 * rehydrator) or marks the row stale: it stops writing that row — so it can
 * never clobber the newer data — and raises a notice asking for a reload.
 */
const SYNC_CHANNEL = 'restura-dexie-sync';
interface SyncMessage {
  table: string;
  name: string;
}
const peerStale = new Set<string>();
const peerRehydrators = new Map<string, () => unknown>();
/** Keys whose next completed write is a rehydrate echo and must not re-broadcast. */
const suppressBroadcastUntil = new Map<string, number>();
let syncChannel: BroadcastChannel | null | undefined;

function getSyncChannel(): BroadcastChannel | null {
  if (syncChannel !== undefined) return syncChannel;
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    syncChannel = null;
    return null;
  }
  try {
    const channel = new BroadcastChannel(SYNC_CHANNEL);
    channel.onmessage = (event: MessageEvent<SyncMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg.table !== 'string' || typeof msg.name !== 'string') return;
      handlePeerWrite(`${msg.table}/${msg.name}`);
    };
    syncChannel = channel;
  } catch {
    syncChannel = null;
  }
  return syncChannel;
}

function handlePeerWrite(key: string): void {
  if (typeof window === 'undefined') return;
  const rehydrate = peerRehydrators.get(key);
  if (rehydrate) {
    suppressBroadcastUntil.set(key, Date.now() + 2000);
    try {
      void Promise.resolve(rehydrate()).catch((error: unknown) => {
        console.error(`[dexie-storage] peer rehydrate failed for ${key}:`, error);
      });
    } catch (error) {
      console.error(`[dexie-storage] peer rehydrate failed for ${key}:`, error);
    }
    return;
  }
  peerStale.add(key);
  signalPeerChanged(key);
}

export function broadcastWrite(tableName: string, name: string): void {
  const key = `${tableName}/${name}`;
  const until = suppressBroadcastUntil.get(key);
  if (until !== undefined) {
    suppressBroadcastUntil.delete(key);
    if (Date.now() < until) return;
  }
  try {
    getSyncChannel()?.postMessage({ table: tableName, name } satisfies SyncMessage);
  } catch {
    /* best-effort */
  }
}

/**
 * Opt a store into live cross-tab sync: `rehydrate` (typically
 * `() => useStore.persist.rehydrate()`) runs when another tab writes this row.
 * Stores that do not register are marked stale instead (see above).
 */
export function registerPeerRehydrator(
  tableName: string,
  name: string,
  rehydrate: () => unknown
): () => void {
  getSyncChannel();
  const key = `${tableName}/${name}`;
  peerRehydrators.set(key, rehydrate);
  return () => {
    if (peerRehydrators.get(key) === rehydrate) peerRehydrators.delete(key);
  };
}

export function isPeerStale(key: string): boolean {
  return peerStale.has(key);
}

export function clearPeerStale(key: string): void {
  peerStale.delete(key);
}

/** Test-only: forget all coordination state. */
export function resetWriteCoordinationForTests(): void {
  persistenceFrozen = false;
  peerStale.clear();
  peerRehydrators.clear();
  suppressBroadcastUntil.clear();
  writeQueues.clear();
  syncChannel?.close();
  syncChannel = undefined;
}
