/**
 * Hydration-read tracking and write gates for the Dexie persist adapters.
 * Split out of dexie-storage.ts.
 *
 * A Dexie adapter's `getItem` is the zustand persist HYDRATION read (initial
 * hydrate, `persist.rehydrate()`, a peer-triggered rehydrate). A persist
 * snapshot issued while such a read is in flight was built on the store's
 * pre-hydration state, so it must not overwrite a row the read found (see
 * `hydrationAllows`). Any other reader must use {@link readPersistedItem},
 * which reads without registering a hydration read: a plain read never resets
 * the store, so it must never cause a concurrent write to be dropped.
 */

import type { PersistStorage, StorageValue } from 'zustand/middleware';
import { isPeerRehydrating, peerWriteGeneration } from './writeCoordination';

/**
 * Latest hydration read per `table/name`. `settled` flips when the read
 * resolves (before zustand merges it); `hadRow` records whether it returned a
 * persisted value.
 */
interface HydrationRead {
  done: Promise<void>;
  settled: boolean;
  hadRow: boolean;
}
const hydration = new Map<string, HydrationRead>();

/**
 * What a write must be checked against, captured when the store hands the
 * adapter its snapshot (for a debounced wrapper: when the wrapper receives
 * it, not when it flushes):
 *  - `read`: the hydration read that was in flight then, if any;
 *  - `generation`: the row's peer-write generation then (a snapshot older than
 *    a peer write is skipped, see writeCoordination);
 *  - `echo`: issued during a peer rehydrate, so not re-broadcast.
 */
export interface WriteGate {
  read: HydrationRead | undefined;
  generation: number;
  echo: boolean;
}

/** Register `pending` as the latest hydration read of `key`. */
export function trackHydrationRead(key: string, pending: Promise<unknown>): void {
  const entry: HydrationRead = { done: Promise.resolve(), settled: false, hadRow: false };
  entry.done = pending.then(
    (value) => {
      entry.hadRow = value !== null && value !== undefined;
      entry.settled = true;
    },
    () => {
      entry.settled = true;
    }
  );
  hydration.set(key, entry);
}

/** Settles once every hydration read started so far has finished. Never rejects. */
export async function whenHydrationReadsSettled(): Promise<void> {
  await Promise.all([...hydration.values()].map((entry) => entry.done));
}

export function captureWriteGate(key: string): WriteGate {
  const current = hydration.get(key);
  return {
    read: current && !current.settled ? current : undefined,
    generation: peerWriteGeneration(key),
    echo: isPeerRehydrating(key),
  };
}

/**
 * Pre-hydration snapshots: a snapshot taken before this row's hydration read
 * resolved was built on the store's pre-hydration state (defaults on first
 * load, e.g. addHistoryItem before hydration → `[newItem]`). Writing it after
 * the read would replace the real row. So when the read found a row, the
 * snapshot is dropped:
 *  - default merge: hydration overlays the row over memory, so the change is
 *    gone from memory too; disk and memory agree.
 *  - custom merges may keep part of the change in memory; it reaches disk only
 *    with the store's next write. During a peer rehydrate of a synced store the
 *    peer's row wins (last writer wins, see writeCoordination
 *    `registerPeerRehydrator`): the dropped edit is not re-persisted.
 *  - migrated hydration: zustand writes again AFTER the merge; that snapshot
 *    is post-hydration and is written normally.
 * When the read found no row there is nothing to clobber, so the snapshot is
 * written (first-run edits are not lost). A read that starts after the
 * snapshot was taken but before it is written gates it the same way.
 */
export async function hydrationAllows(
  key: string,
  op: 'write' | 'remove',
  gate: WriteGate
): Promise<boolean> {
  let entry = gate.read;
  if (!entry) {
    const current = hydration.get(key);
    entry = current && !current.settled ? current : undefined;
  }
  while (entry) {
    await entry.done;
    if (entry.hadRow && op === 'write') {
      console.warn(
        `[dexie-storage] not writing "${key}": the change was made before the stored ` +
          `data finished loading and would overwrite it.`
      );
      return false;
    }
    const next = hydration.get(key);
    entry = next && next !== entry && !next.settled ? next : undefined;
  }
  return true;
}

export function resetHydrationGateForTests(): void {
  hydration.clear();
}

/** Extra entry points a Dexie adapter exposes to wrappers and plain readers. */
export interface GatedStorageHooks<T> {
  capture: (name: string) => WriteGate;
  setItem: (name: string, value: StorageValue<T>, gate: WriteGate) => Promise<void>;
  /** Read without registering a hydration read and without side effects. */
  peek: (name: string) => Promise<StorageValue<T> | null>;
}
const hooksByStorage = new WeakMap<object, GatedStorageHooks<never>>();

export function registerGatedStorage<T>(
  storage: PersistStorage<T>,
  hooks: GatedStorageHooks<T>
): void {
  hooksByStorage.set(storage, hooks as unknown as GatedStorageHooks<never>);
}

function hooksOf<T>(storage: PersistStorage<T>): GatedStorageHooks<T> | undefined {
  return hooksByStorage.get(storage) as unknown as GatedStorageHooks<T> | undefined;
}

/**
 * Give a pass-through wrapper the hooks of the storage it wraps, so gated
 * writes and side-effect-free reads (`readPersistedItem`) still reach the Dexie
 * adapter through it. No-op when `inner` has none.
 */
export function forwardGatedStorageHooks<T>(
  inner: PersistStorage<T>,
  outer: PersistStorage<T>
): void {
  const hooks = hooksOf(inner);
  if (hooks) registerGatedStorage(outer, hooks);
}

/** Capture the write gate for a snapshot received now (undefined for non-Dexie storage). */
export function captureStorageWriteGate<T>(
  storage: PersistStorage<T>,
  name: string
): WriteGate | undefined {
  return hooksOf(storage)?.capture(name);
}

/** Write a snapshot checked against the gate captured when it was received. */
export async function setStorageItemGated<T>(
  storage: PersistStorage<T>,
  name: string,
  value: StorageValue<T>,
  gate: WriteGate | undefined
): Promise<void> {
  const hooks = hooksOf(storage);
  if (hooks && gate) await hooks.setItem(name, value, gate);
  else await storage.setItem(name, value);
}

/**
 * Read a persisted row WITHOUT it counting as a hydration read (for callers
 * that only inspect the stored value, e.g. MCP settings polling). Falls back to
 * `getItem` for storage that is not a Dexie adapter.
 */
export async function readPersistedItem<T>(
  storage: PersistStorage<T>,
  name: string
): Promise<StorageValue<T> | null> {
  const hooks = hooksOf(storage);
  if (hooks) return hooks.peek(name);
  return (await storage.getItem(name)) ?? null;
}
