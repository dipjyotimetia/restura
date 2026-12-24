import { isNoAuth } from '@shared/auth/inheritance';
import { upgradeStreamPlaceholders } from '@shared/collections/postman/parse-v3-streaming';
import {
  addItem,
  moveItem,
  removeItem,
  updateItem,
  updateRoot,
} from '@shared/collections/tree-edit';
import { materializeLegacySocketIo } from '@shared/opencollection/stream-items';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { redactMcpCollectionsForWebPersistence } from '@/lib/shared/mcpWebPersistence';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { readPersistedItem } from '@/lib/shared/persistence/hydrationGate';
import { whenPersistWritesSettled } from '@/lib/shared/persistence/pendingWrites';
import { createRewriteAfterHydrate } from '@/lib/shared/persistence/rewriteAfterHydrate';
import {
  isPersistedRecord,
  mapPersistedArray,
  passthroughStep,
} from '@/lib/shared/persistence/steps';
import type { MigrationStep } from '@/lib/shared/persistence/types';
import { migrateAuthConfigToSecretRef } from '@/lib/shared/secretRef-migrations';
import { validateCollection } from '@/lib/shared/store-validators';
import type { AuthConfig, Collection, CollectionItem } from '@/types';
import { collectionsClientCertForPlatform } from './lib/clientCertPersistence';

/**
 * Walk a collection tree and re-wrap every request's `auth` plus the
 * collection-level `auth` (if any) through the SecretValue migration.
 * Idempotent — safe on already-migrated trees.
 */
function migrateCollectionAuth(collection: Collection): Collection {
  const migratedItems = collection.items?.map((item) => migrateItemAuth(item)) ?? [];
  const auth = collection.auth ? migrateAuthConfigToSecretRef(collection.auth) : undefined;
  return { ...collection, items: migratedItems, ...(auth ? { auth } : {}) };
}

/**
 * Per-collection guard for the rehydrate migration: one malformed legacy
 * collection must not reject the whole migrate (the store would hydrate empty
 * and the next persisted write would overwrite the user's data). On failure the
 * collection is kept exactly as stored.
 */
function migrateCollectionAuthSafely(collection: Collection): Collection {
  try {
    return migrateCollectionAuth(collection);
  } catch (err) {
    console.warn(
      `[collections] Could not migrate auth for a legacy collection (${
        err instanceof Error ? err.name : 'error'
      }); it was kept unchanged`
    );
    return collection;
  }
}

/**
 * Pre-#1209 Postman WebSocket / Socket.IO placeholder folders → native items
 * (rebuilt from their `_postman` sidecar). Idempotent; unchanged collections
 * keep their reference.
 */
function upgradeCollectionPlaceholders(collection: Collection): Collection {
  const items = upgradeStreamPlaceholders(collection.items ?? []);
  return items === collection.items ? collection : { ...collection, items };
}

/**
 * v3 → v4 (#1209): Postman placeholder folders become native items, and
 * Socket.IO entries an older OpenCollection import kept only in the cached
 * root `_oc` (then an opaque pass-through) become native Socket.IO items —
 * the extension is now rebuilt from the live tree, so they would otherwise
 * be dropped on the next export.
 */
export function migrateCollectionToV4(collection: Collection): Collection {
  // One malformed collection must never reject the whole rehydrate: the store
  // would come back empty and the next persisted `set` would overwrite the
  // user's data. Keep it as it was (it still loads and round-trips).
  try {
    if (!collection || typeof collection !== 'object') return collection;
    return materializeLegacySocketIo(upgradeCollectionPlaceholders(collection));
  } catch (err) {
    console.warn(
      `[collections] Could not upgrade WebSocket / Socket.IO items in a collection (${
        err instanceof Error ? err.name : 'error'
      }); it was kept unchanged`
    );
    return collection;
  }
}

/**
 * An import marks "No Auth" on the item. The auth itself says it here, because
 * tabs, copies and saves take the request or the folder's auth without the item.
 */
function migratedAuth(item: CollectionItem, auth: AuthConfig | undefined): AuthConfig | undefined {
  const migrated = migrateAuthConfigToSecretRef(auth);
  return isNoAuth(item) ? { ...migrated, type: 'none', inherit: false } : migrated;
}

function migrateItemAuth(item: CollectionItem): CollectionItem {
  if (item.type === 'folder') {
    const folderAuth = item.auth || isNoAuth(item) ? migratedAuth(item, item.auth) : undefined;
    return {
      ...item,
      items: item.items?.map((sub) => migrateItemAuth(sub)) ?? [],
      ...(folderAuth ? { auth: folderAuth } : {}),
    };
  }
  if (item.request && ('auth' in item.request || item.request.type === 'websocket')) {
    const auth = migratedAuth(item, item.request.auth);
    if (auth) {
      return { ...item, request: { ...item.request, auth } as typeof item.request };
    }
  }
  return item;
}

/** Find an item anywhere in a tree by id (depth-first). */
function findItem(items: CollectionItem[], itemId: string): CollectionItem | undefined {
  for (const i of items) {
    if (i.id === itemId) return i;
    if (i.items) {
      const found = findItem(i.items, itemId);
      if (found) return found;
    }
  }
  return undefined;
}

interface CollectionState {
  collections: Collection[];
  activeCollectionId: string | null;

  // Actions
  addCollection: (collection: Collection) => void;
  /**
   * Run the same migrations + schema validation `addCollection` applies and
   * return the result, without touching state. Throws on an invalid
   * collection — callers about to delete something (import "Replace") check
   * first so a bad import can't destroy the existing collection.
   */
  prepareCollection: (collection: Collection) => Collection;
  updateCollection: (id: string, updates: Partial<Collection>) => void;
  removeCollection: (id: string) => void;
  setActiveCollection: (id: string | null) => void;
  addItemToCollection: (collectionId: string, item: CollectionItem, parentId?: string) => void;
  updateCollectionItem: (
    collectionId: string,
    itemId: string,
    updates: Partial<CollectionItem>
  ) => void;
  updateAnyCollectionItem: (itemId: string, updates: Partial<CollectionItem>) => void;
  removeCollectionItem: (collectionId: string, itemId: string) => void;
  /**
   * Move an item within a collection tree — reparent into a folder and/or
   * reorder relative to a sibling. `parentId: undefined` targets the root.
   * `beforeId` inserts before that sibling; omit to append. No-ops on a
   * self-drop or a drop into the item's own descendant (cycle guard).
   */
  moveCollectionItem: (
    collectionId: string,
    itemId: string,
    target: { parentId?: string; beforeId?: string }
  ) => void;
  getCollectionById: (id: string) => Collection | undefined;
  /** Find the collection that contains a given item (request) id, at any depth. */
  getCollectionByItemId: (itemId: string) => Collection | undefined;
  createNewCollection: (name: string) => Collection;
  /**
   * Bulk-apply `pm.collectionVariables.set/unset` mutations captured by a
   * script run back onto the collection's `variables` list — the write-back
   * half of `pm.collectionVariables` (mirrors `useGlobalsStore.
   * applyMutations`, but against `KeyValue[]` instead of a flat map).
   * `null` removes the key; a string sets/creates it (enabled: true).
   * No-op if the collection doesn't exist.
   */
  applyCollectionVarMutations: (
    collectionId: string,
    mutations: Record<string, string | null>
  ) => void;
}

/** Persisted schema version: one step per bump below; the newer-row guard reads it too. */
const COLLECTION_STORE_VERSION = 5;

/**
 * One step per version bump. Each step is total (a malformed collection is
 * kept as it was), so an upgrade never quarantines a user's collections.
 * __tests__/storeUpgrades.test.ts hydrates a fixture of every released version.
 */
export const collectionMigrationSteps: MigrationStep[] = [
  // v1 rows lived in localStorage; the Dexie move kept the shape.
  passthroughStep(1, 'dexie-storage'),
  // v3: auth secrets widened to SecretValue (ADR-0007).
  {
    name: 'auth-secret-values',
    fromVersion: 2,
    apply: (state) => ({
      state: mapPersistedArray(state, 'collections', (c) =>
        migrateCollectionAuthSafely(c as Collection)
      ),
    }),
  },
  // v4: WebSocket / Socket.IO placeholder folders became native items (#1209).
  {
    name: 'native-stream-items',
    fromVersion: 3,
    apply: (state) => ({
      state: mapPersistedArray(state, 'collections', (c) => migrateCollectionToV4(c as Collection)),
    }),
  },
  // v5: per-request client-cert key material dropped on web. The scrub is in
  // `merge`; the bump makes zustand rewrite rows stored before it.
  passthroughStep(4, 'web-client-cert-rewrite'),
];

/**
 * `merge` only scrubs memory: a same-version row (e.g. a restored backup) would
 * keep client-cert plaintext on disk until the next write.
 */
const rewriteAfterHydrate = createRewriteAfterHydrate();

/** Do not enter the persist middleware at all when an item edit changed nothing. */
function applyTreeEdit(
  collections: Collection[],
  collectionId: string,
  edit: (collection: Collection) => Collection,
  set: (state: Pick<CollectionState, 'collections'>) => void
): void {
  let changed: Collection[] | undefined;
  for (const [index, collection] of collections.entries()) {
    if (collection.id !== collectionId) continue;
    const next = edit(collection);
    if (next !== collection) {
      changed ??= collections.slice();
      changed[index] = next;
    }
  }
  if (changed) set({ collections: changed });
}

export const useCollectionStore = create<CollectionState>()(
  persist(
    (set, get) => ({
      collections: [],
      activeCollectionId: null,

      prepareCollection: (collection) => {
        const migrated = migrateCollectionAuth(migrateCollectionToV4(collection));
        validateCollection(migrated);
        return migrated;
      },

      addCollection: (collection) => {
        const migrated = get().prepareCollection(collection);
        set((state) => ({
          collections: [...state.collections, migrated],
        }));
      },

      updateCollection: (id, updates) =>
        set((state) => ({
          collections: state.collections.map((col) => {
            if (col.id !== id) return col;
            const next = migrateCollectionAuth(migrateCollectionToV4(updateRoot(col, updates)));
            validateCollection(next);
            return next;
          }),
        })),

      removeCollection: (id) =>
        set((state) => ({
          collections: state.collections.filter((col) => col.id !== id),
          activeCollectionId: state.activeCollectionId === id ? null : state.activeCollectionId,
        })),

      setActiveCollection: (id) => set({ activeCollectionId: id }),

      addItemToCollection: (collectionId, item, parentId) =>
        applyTreeEdit(get().collections, collectionId, (col) => addItem(col, item, parentId), set),

      updateCollectionItem: (collectionId, itemId, updates) =>
        applyTreeEdit(
          get().collections,
          collectionId,
          (col) => updateItem(col, itemId, updates),
          set
        ),

      removeCollectionItem: (collectionId, itemId) =>
        applyTreeEdit(get().collections, collectionId, (col) => removeItem(col, itemId), set),

      moveCollectionItem: (collectionId, itemId, target) =>
        applyTreeEdit(get().collections, collectionId, (col) => moveItem(col, itemId, target), set),

      updateAnyCollectionItem: (itemId, updates) => {
        const col = get().collections.find((c) => {
          const search = (items: CollectionItem[]): boolean =>
            items.some((i) => i.id === itemId || (i.items ? search(i.items) : false));
          return search(c.items);
        });
        if (col) get().updateCollectionItem(col.id, itemId, updates);
      },

      getCollectionById: (id) => get().collections.find((col) => col.id === id),

      getCollectionByItemId: (itemId) =>
        get().collections.find((col) => findItem(col.items, itemId) !== undefined),

      createNewCollection: (name) => ({
        id: uuidv4(),
        name,
        items: [],
      }),

      applyCollectionVarMutations: (collectionId, mutations) =>
        set((state) => ({
          collections: state.collections.map((col) => {
            if (col.id !== collectionId) return col;
            let changed = false;
            let next = col.variables ?? [];
            for (const [key, value] of Object.entries(mutations)) {
              const existing = next.filter((v) => v.key === key);
              // Mirrors applyEnvironmentMutations: a secret-backed row is never
              // overwritten or removed by a script, so plaintext never lands in
              // the collection (ADR-0007).
              if (existing.some((v) => v.secretRef !== undefined)) continue;
              if (value === null) {
                if (existing.length === 0) continue;
                next = next.filter((v) => v.key !== key);
                changed = true;
              } else if (existing.length === 0) {
                next = [...next, { id: uuidv4(), key, value, enabled: true }];
                changed = true;
              } else if (existing.some((v) => v.value !== value || !v.enabled)) {
                // A script set re-enables the row; a disabled row is never used.
                next = next.map((v) => (v.key === key ? { ...v, value, enabled: true } : v));
                changed = true;
              }
            }
            if (!changed) return col;
            // Same staleness rule as updateCollection: a real variables change
            // makes the root `_postman` sidecar stale. Root `_oc` is kept —
            // internalToOC re-checks root variables freshness itself.
            return updateRoot(col, { variables: next });
          }),
        })),
    }),
    createPersistedStore<CollectionState>({
      store: 'collections',
      persistName: 'collection-storage',
      version: COLLECTION_STORE_VERSION,
      steps: collectionMigrationSteps,
      // #896: saved MCP credentials never reach the browser's unencrypted
      // IndexedDB (desktop passes through — its store is keychain-encrypted).
      // Pick data fields explicitly: spreading `state` would hand every action
      // function to the storage adapter (JSON then drops them silently).
      // Per-request client-cert private material never persists on web either.
      partialize: (state) => ({
        collections: collectionsClientCertForPlatform(
          redactMcpCollectionsForWebPersistence(state.collections)
        ),
        activeCollectionId: state.activeCollectionId,
      }),
      // Runs on every rehydrate (after `migrate` when the version changed):
      // web drops client-cert key material already sitting in IndexedDB.
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<CollectionState>;
        const merged = { ...currentState, ...persisted };
        if (!Array.isArray(merged.collections)) return merged;
        const collections = rewriteAfterHydrate.scrub(
          merged.collections,
          collectionsClientCertForPlatform
        );
        return { ...merged, collections };
      },
      onRehydrate: (state) => {
        if (state) {
          console.debug('Collection store rehydrated from Dexie successfully');
          rewriteAfterHydrate.onHydrated(useCollectionStore);
        }
      },
    })
  )
);

/** Wait for persisted collections without coupling callers to Zustand middleware. */
export async function waitForCollectionHydration(): Promise<void> {
  const persistence = useCollectionStore.persist;
  if (!persistence || persistence.hasHydrated()) return;
  await new Promise<void>((resolve) => {
    const stop = persistence.onFinishHydration(() => {
      stop();
      resolve();
    });
  });
}

/**
 * Whether the collection in memory is the one on disk, once every write issued
 * so far has landed. False when a write was refused or failed (storage full)
 * or when another tab saved a different version: this store does not follow
 * other tabs. A store with no row at all has nothing to disagree with.
 */
export async function isCollectionSaved(collectionId: string): Promise<boolean> {
  const { storage, name, partialize } = useCollectionStore.persist.getOptions();
  if (!storage || !name || !partialize) return true;
  const inMemory = () =>
    useCollectionStore.getState().collections.find((c) => c.id === collectionId);
  const find = (state: unknown): unknown => {
    const collections: unknown = isPersistedRecord(state) ? state.collections : undefined;
    return Array.isArray(collections)
      ? collections.find((c: unknown) => isPersistedRecord(c) && c.id === collectionId)
      : undefined;
  };
  // An edit made while the row is being read is not a mismatch: look again.
  for (let attempt = 0; attempt < 3; attempt++) {
    await whenPersistWritesSettled();
    const before = inMemory();
    const row = await readPersistedItem(storage, name);
    if (!row) return true;
    if (inMemory() !== before) continue;
    return (
      JSON.stringify(find(partialize(useCollectionStore.getState()))) ===
      JSON.stringify(find(row.state))
    );
  }
  return false;
}

/** Inspect the cross-tab row without triggering a hydration read or writing it back. */
export async function readPersistedCollectionIds(): Promise<string[] | null> {
  try {
    const options = useCollectionStore.persist?.getOptions();
    if (!options?.storage || !options.name) return null;
    const row = await readPersistedItem(options.storage, options.name);
    const collections = isPersistedRecord(row?.state) ? row.state.collections : undefined;
    if (!Array.isArray(collections)) return null;
    const ids: string[] = [];
    const entries: readonly unknown[] = collections;
    for (const entry of entries) {
      if (typeof entry !== 'object' || !entry || !('id' in entry) || typeof entry.id !== 'string') {
        return null;
      }
      ids.push(entry.id);
    }
    return ids;
  } catch {
    return null;
  }
}
