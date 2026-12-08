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
/** Re-persist a synced store's current in-memory state (see notePeerDroppedWrite). */
const peerRepersisters = new Map<string, () => unknown>();
/**
 * Per-row count of peer writes heard. A write captures it when issued; a
 * snapshot issued before a peer write that is still queued or encrypting when
 * the peer write arrives is older than the peer's row, so the adapter skips it
 * instead of landing it after (or racing) the rehydrate.
 */
const peerGeneration = new Map<string, number>();
/** Synced rows that dropped a local write while their peer rehydrate ran. */
const droppedDuringPeerRehydrate = new Set<string>();
/**
 * Keys whose peer-triggered rehydrate is in flight (count, for overlapping
 * peer messages). A write ISSUED while its key is listed here is the rehydrate's
 * own echo (zustand re-persists a migrated row; onRehydrate hooks may setState)
 * and must not re-broadcast, or two tabs would ping-pong. The flag is captured
 * when the write is issued, never consumed by "the next write", so a real edit
 * made after the rehydrate settles always broadcasts.
 */
const peerRehydrating = new Map<string, number>();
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
  peerGeneration.set(key, (peerGeneration.get(key) ?? 0) + 1);
  const rehydrate = peerRehydrators.get(key);
  if (rehydrate) {
    peerRehydrating.set(key, (peerRehydrating.get(key) ?? 0) + 1);
    const done = () => {
      const n = (peerRehydrating.get(key) ?? 1) - 1;
      if (n > 0) {
        peerRehydrating.set(key, n);
        return;
      }
      peerRehydrating.delete(key);
      if (droppedDuringPeerRehydrate.delete(key)) repersist(key);
    };
    try {
      void Promise.resolve(rehydrate())
        .catch((error: unknown) => {
          console.error(`[dexie-storage] peer rehydrate failed for ${key}:`, error);
        })
        .finally(done);
    } catch (error) {
      done();
      console.error(`[dexie-storage] peer rehydrate failed for ${key}:`, error);
    }
    return;
  }
  peerStale.add(key);
  signalPeerChanged(key);
}

/**
 * Start listening for peer writes. Called on every hydration read: a tab that
 * has loaded a row but not yet written it must still hear that a peer changed
 * it, or its first write would clobber the newer data.
 */
export function listenForPeerWrites(): void {
  getSyncChannel();
}

/** The row's peer-write generation; capture it when a write is issued. */
export function peerWriteGeneration(key: string): number {
  return peerGeneration.get(key) ?? 0;
}

function repersist(key: string): void {
  const run = peerRepersisters.get(key);
  if (!run) return;
  try {
    void Promise.resolve(run()).catch((error: unknown) => {
      console.error(`[dexie-storage] re-persist failed for ${key}:`, error);
    });
  } catch (error) {
    console.error(`[dexie-storage] re-persist failed for ${key}:`, error);
  }
}

/**
 * A local write to a peer-synced row was dropped because a peer wrote the row
 * (it was older than the peer write, or issued before the rehydrate read
 * settled). The store's in-memory state after the rehydrate is the merged
 * result, so re-persist it once no peer rehydrate of the row is running: an
 * edit a custom merge kept in memory then reaches disk instead of being lost.
 */
export function notePeerDroppedWrite(key: string): void {
  if (peerRehydrating.has(key)) droppedDuringPeerRehydrate.add(key);
  else repersist(key);
}

/** True while a peer-triggered rehydrate of `key` runs; capture it when a write is issued. */
export function isPeerRehydrating(key: string): boolean {
  return peerRehydrating.has(key);
}

/** Announce a completed write to peers. `echo` writes (see above) are not announced. */
export function broadcastWrite(tableName: string, name: string, echo = false): void {
  if (echo) return;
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
  rehydrate: () => unknown,
  repersistState?: () => unknown
): () => void {
  getSyncChannel();
  const key = `${tableName}/${name}`;
  peerRehydrators.set(key, rehydrate);
  if (repersistState) peerRepersisters.set(key, repersistState);
  return () => {
    if (peerRehydrators.get(key) === rehydrate) peerRehydrators.delete(key);
    if (peerRepersisters.get(key) === repersistState) peerRepersisters.delete(key);
  };
}

/**
 * Rows this build must never write, with the reason (e.g. the row was written
 * by a NEWER schema version: re-saving it under this build's older version
 * would make the newer build re-run its migrations on already-migrated data).
 * Latched for the page's lifetime; the row stays exactly as it is on disk.
 */
const writeBlocked = new Map<string, string>();

export function blockRowWrites(key: string, reason: string): void {
  writeBlocked.set(key, reason);
}

export function rowWriteBlockReason(key: string): string | undefined {
  return writeBlocked.get(key);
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
  peerRehydrating.clear();
  peerRepersisters.clear();
  peerGeneration.clear();
  droppedDuringPeerRehydrate.clear();
  writeBlocked.clear();
  writeQueues.clear();
  syncChannel?.close();
  syncChannel = undefined;
}
