/**
 * Factory that turns a `MigrationDescriptor` into a fully-wired zustand
 * `PersistOptions` object (Gap #6). Centralises:
 *   - storage adapter selection (via `dexieStorageAdapters[descriptor.store]`)
 *   - migrate (via `runMigrations` + optional quarantine)
 *   - onRehydrateStorage error logging
 *   - migration telemetry emit
 *
 * Stores consume it via:
 *   create(persist((set,get) => ({ ... }), createPersistedStore<State>(descriptor)))
 *
 * Adopted by the connection-protocol, graphql/proto, console, collectionRuns,
 * globals, workflow, cookies, ai-chat, eval-runs, arena and file-collection
 * stores. The stores that still hand-roll `persist` (collections, history,
 * settings, request, environment, ai-lab) have a monolithic `migrate`; adopting
 * them requires decomposing it into version-keyed `steps`, which is
 * data-sensitive and done deliberately per store. The `hand-wired persist
 * storage` ratchet in scripts/architecture.config.mts caps that list.
 */

import type { PersistOptions, PersistStorage } from 'zustand/middleware';
import { dexieStorageAdapters } from '@/lib/shared/dexie-storage';
import { holdNewerRow } from './newerVersionGuard';
import { quarantineState } from './quarantine';
import { runMigrations, validatePersistedState } from './runMigrations';
import { migrationTelemetry } from './telemetry';
import type { MigrationDescriptor, StoreName } from './types';
import { registerPersistedStoreVersion } from './versionRegistry';
import { registerPeerRehydrator } from './writeCoordination';

/** The persisted row each factory-built storage writes, keyed by that storage object. */
const rowOfStorage = new WeakMap<object, { table: StoreName; name: string }>();

/** The slice of a zustand persisted store `syncPersistedStoreAcrossTabs` needs. */
export interface PeerSyncableStore {
  getState: () => unknown;
  persist: {
    getOptions: () => {
      storage?: unknown;
      name?: string;
      version?: number;
      partialize?: (state: never) => unknown;
    };
    rehydrate: () => Promise<void> | void;
  };
}

/**
 * Post-create hook for stores built with `createPersistedStore`: when another
 * tab writes this store's row, re-read it (`persist.rehydrate()`) instead of
 * latching the row stale (which drops every later write here until reload).
 * zustand never hands persist options the store API, so the factory cannot do
 * this itself; call it once after `create(...)`. A store whose options did not
 * come from the factory is left on the stale latch. Returns an unregister fn.
 *
 * If a local write to the row is dropped because of the peer write (it was
 * older than the peer's, or issued before the rehydrate read settled), the
 * store's merged in-memory state is re-persisted once the rehydrate settles.
 */
export function syncPersistedStoreAcrossTabs(store: PeerSyncableStore): () => void {
  const storage = store.persist.getOptions().storage;
  const row =
    typeof storage === 'object' && storage !== null ? rowOfStorage.get(storage) : undefined;
  if (!row) return () => undefined;
  const repersist = () => {
    const options = store.persist.getOptions();
    const state = options.partialize
      ? options.partialize(store.getState() as never)
      : store.getState();
    return (storage as PersistStorage<unknown>).setItem(row.name, {
      state,
      version: options.version ?? 0,
    });
  };
  return registerPeerRehydrator(row.table, row.name, () => store.persist.rehydrate(), repersist);
}

export function createPersistedStore<T>(descriptor: MigrationDescriptor<T>): PersistOptions<T> {
  registerPersistedStoreVersion(descriptor.store, {
    persistName: descriptor.persistName,
    version: descriptor.version,
  });
  // The adapter is a generic encrypted-blob store typed `PersistStorage<unknown>`;
  // each descriptor declares the exact T it persists, so narrowing here is
  // sound — descriptor.store selects the table whose typed slot matches T.
  const baseStorage = dexieStorageAdapters[descriptor.store]() as unknown as PersistStorage<T>;
  const wrapped = descriptor.wrapStorage ? descriptor.wrapStorage(baseStorage) : baseStorage;
  // A per-store object so syncPersistedStoreAcrossTabs can find this row from
  // `persist.getOptions().storage` even if adapters are shared (test mocks).
  const storage: PersistStorage<T> = {
    getItem: (name) => wrapped.getItem(name),
    setItem: (name, value) => wrapped.setItem(name, value),
    removeItem: (name) => wrapped.removeItem(name),
  };
  rowOfStorage.set(storage, { table: descriptor.store, name: descriptor.persistName });
  const opts: PersistOptions<T> = {
    name: descriptor.persistName,
    version: descriptor.version,
    storage,
    migrate: async (persistedState: unknown, version: number) => {
      const outcome = runMigrations(descriptor, persistedState, version);
      migrationTelemetry.emit(outcome);
      if (outcome.kind === 'quarantined') {
        await quarantineState(outcome.quarantineKey, persistedState, outcome.reason);
        // Returning undefined → zustand uses the store's initialState.
        return undefined as unknown as T;
      }
      if (outcome.kind === 'newer') {
        // Written by a newer build: keep it in memory but never write it back
        // (zustand re-saves after every migrate), so the row stays intact for
        // the newer build. Edits in this session are not saved.
        holdNewerRow(descriptor.store, descriptor.persistName, outcome.from, outcome.to);
        return persistedState as T;
      }
      if (outcome.kind === 'noop') {
        return persistedState as T;
      }
      return outcome.state as T;
    },
    // zustand only calls `migrate` on a version mismatch, so a same-version row
    // reaches the store through `merge` alone. Gate it on the schema here too;
    // a rejected row is quarantined and the store keeps its current state.
    // The validated row overlays current state exactly like zustand's default
    // shallow merge (the parsed copy is not used, so a partial schema never
    // strips fields on every launch).
    merge: (persistedState: unknown, currentState: T): T => {
      if (typeof persistedState !== 'object' || persistedState === null) return currentState;
      const validated = validatePersistedState(descriptor, persistedState, descriptor.version);
      if (validated.kind === 'quarantined') {
        migrationTelemetry.emit(validated);
        void quarantineState(validated.quarantineKey, persistedState, validated.reason);
        return currentState;
      }
      return { ...currentState, ...persistedState };
    },
    onRehydrateStorage: () => (state, error) => {
      if (error) {
        console.error(`[persist:${descriptor.store}] rehydrate failed:`, error);
      }
      descriptor.onRehydrate?.(state, error);
    },
  };
  if (descriptor.partialize) {
    // zustand over-narrows partialize to `T → T` in its type; at runtime it
    // accepts `T → Partial<T>` (the persist middleware merges with initial
    // state). Cast lets descriptors declare the honest `Partial<T>` shape.
    opts.partialize = descriptor.partialize as unknown as (state: T) => T;
  }
  return opts;
}
