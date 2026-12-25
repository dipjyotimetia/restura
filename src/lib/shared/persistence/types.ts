/**
 * State-migration framework types (Gap #6). Single source of truth for the
 * shape of every Zustand store's persistence and migration graph.
 *
 * Each store declares a `MigrationDescriptor`; the `createPersistedStore`
 * factory builds the corresponding zustand `persist` options from it.
 * Migration failures quarantine the raw bytes into `metadata` so pre-1.0
 * data is recoverable rather than silently dropped.
 */

import type { ZodType } from 'zod';
import type { PersistStorage } from 'zustand/middleware';

/**
 * All persisted Zustand store names. Kept in lockstep with the
 * `dexieStorageAdapters` registry in `src/lib/shared/dexie-storage.ts` — every
 * adapter key must have a matching entry here so a descriptor can reference any
 * persisted store.
 */
export type StoreName =
  | 'collections'
  | 'environments'
  | 'history'
  | 'settings'
  | 'cookies'
  | 'workflows'
  | 'fileCollections'
  | 'requestTabs'
  | 'websocketConnections'
  | 'sseConnections'
  | 'mcpConnections'
  | 'kafkaConnections'
  | 'mqttConnections'
  | 'socketioConnections'
  | 'console'
  | 'graphqlSchemas'
  | 'protoFiles'
  | 'aiChat'
  | 'aiLab'
  | 'evalRuns'
  | 'arenaRuns'
  | 'collectionRuns'
  | 'globals'
  | 'shareLinks'
  | 'sidebarTree';

/** A single field that a migration dropped or coerced. */
export interface LossyEvent {
  /** Dotted path into the persisted state, e.g. "schemas['url1'].errors". */
  field: string;
  reason: 'dropped' | 'coerced' | 'truncated';
  detail?: string;
}

/**
 * One migration step. Each step advances `fromVersion` → `fromVersion + 1`.
 * Steps are pure functions over the persisted state — keep them
 * deterministic and side-effect free (apart from logging).
 */
export interface MigrationStep<T = unknown> {
  /** Stable identifier for telemetry / diffing. e.g. 'legacy-localstorage-import'. */
  name: string;
  /** State.version BEFORE this step. Step takes vN, produces vN+1. */
  fromVersion: number;
  apply: (state: unknown) => { state: T; lossy?: LossyEvent[] };
}

/**
 * Per-store persistence + migration descriptor.
 */
export interface MigrationDescriptor<T = unknown> {
  store: StoreName;
  /** zustand persist `name` (the persist key inside Dexie's table). */
  persistName: string;
  /** Current target version. Bump when adding a new MigrationStep. */
  version: number;
  steps: MigrationStep[];
  /** Optional Zod schema run after the final step; failure → quarantine. */
  schema?: ZodType<T>;
  /**
   * Optional partialize. Same semantics as zustand persist.partialize, but the
   * return is `unknown`: a partialize may project to a *structurally different*
   * shape than `T` (e.g. the kafka/mqtt stores redact secrets to sentinels, and
   * the console store trims entries), which `Partial<T>` cannot express. zustand
   * merges whatever is returned back over the initial state on rehydrate.
   */
  partialize?: (state: T) => unknown;
  /**
   * Optional post-rehydrate hook, run after the factory's error logging. Use it
   * for per-record sanitisation that can't be expressed as a whole-state
   * `schema` (e.g. dropping individual corrupt entries while keeping the rest).
   * May mutate the passed state in place, as zustand's `onRehydrateStorage`
   * callback allows.
   */
  onRehydrate?: (state: T | undefined, error: unknown) => void;
  /**
   * Optional custom merge of the persisted row over the store's current state,
   * run on every hydration (zustand only calls `migrate` on a version change, so
   * per-hydration fix-ups such as platform scrubs live here). It runs after the
   * `schema` gate and gets `undefined` when there is no usable row (missing,
   * not an object, or rejected by the schema), so it can still repair the
   * current state (e.g. ensure one request tab). Without it the row overlays
   * current state like zustand's default shallow merge.
   */
  merge?: (persistedState: unknown, currentState: T) => T;
  /**
   * Optional wrapper around the store's Dexie adapter, e.g. `debouncedStorage`
   * for stores that write on every streamed frame. Keeps the adapter lookup
   * inside the factory so no store wires `dexieStorageAdapters` itself.
   */
  wrapStorage?: (storage: PersistStorage<unknown>) => PersistStorage<unknown>;
}

export type MigrationOutcome =
  | {
      kind: 'ok';
      store: StoreName;
      from: number;
      to: number;
      applied: string[];
      lossy: LossyEvent[];
      state: unknown;
    }
  | { kind: 'noop'; store: StoreName; at: number }
  | {
      /** Row written by a newer build: loaded read-only, never re-saved. */
      kind: 'newer';
      store: StoreName;
      from: number;
      to: number;
      state: unknown;
    }
  | {
      kind: 'quarantined';
      store: StoreName;
      from: number | null;
      reason: string;
      /** key under which the raw persisted state was stashed in metadata. */
      quarantineKey: string;
    };
