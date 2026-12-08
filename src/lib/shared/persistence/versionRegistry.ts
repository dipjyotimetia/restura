/**
 * Current persisted-schema version per store table, used by the backup restore
 * preview to say whether a migration will run. Stores built with
 * `createPersistedStore` register themselves; the hand-written ones (see the
 * `hand-wired persist storage` ratchet) are listed here and pinned to their
 * real `persist` options by a test, so the table cannot drift.
 */

import type { StoreName } from './types';

export interface PersistedStoreVersion {
  persistName: string;
  version: number;
}

const registry = new Map<StoreName, PersistedStoreVersion>();

/** Stores that still hand-write `persist`. Verified in versionRegistry.test.ts. */
export const HAND_WRITTEN_STORE_VERSIONS: Partial<Record<StoreName, PersistedStoreVersion>> = {
  collections: { persistName: 'collection-storage', version: 5 },
  environments: { persistName: 'environment-storage', version: 3 },
  history: { persistName: 'history-storage', version: 5 },
  settings: { persistName: 'app-settings-storage', version: 5 },
  requestTabs: { persistName: 'request-storage', version: 5 },
  aiLab: { persistName: 'ai-lab-store', version: 4 },
};

export function registerPersistedStoreVersion(
  store: StoreName,
  entry: PersistedStoreVersion
): void {
  registry.set(store, entry);
}

/** Versions of every store known to this renderer; absent when its module has not loaded. */
export function getPersistedStoreVersions(): Partial<Record<StoreName, PersistedStoreVersion>> {
  return { ...HAND_WRITTEN_STORE_VERSIONS, ...Object.fromEntries(registry) };
}
