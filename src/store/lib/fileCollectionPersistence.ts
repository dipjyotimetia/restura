import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import type { FileCollectionInfo } from '../useFileCollectionStore';

/** The durable part of a file collection's info: its identity and last sync time. */
type PersistedFileCollectionInfo = Pick<
  FileCollectionInfo,
  'collectionId' | 'directoryPath' | 'lastSynced'
>;

/**
 * `syncState`, `isWatching`, `error` and `hasUnsavedChanges` describe this
 * session only, so they are not persisted. On restart
 * `restoreFileCollectionWatchers` reloads every collection from disk (disk is
 * authoritative after a restart; it overwrites unsaved edits whatever these
 * flags say), and `startWatching` sets `isWatching` from the real watcher.
 * Hydrating them as clean also means an edit made *while* that reload runs is
 * caught by the reload guard as a conflict instead of being overwritten.
 */
export function toPersistedFileCollectionInfo(
  info: FileCollectionInfo
): PersistedFileCollectionInfo {
  return {
    collectionId: info.collectionId,
    directoryPath: info.directoryPath,
    lastSynced: info.lastSynced,
  };
}

/** Rebuild a runtime info from a persisted row, dropping stale session fields older rows carry. */
export function hydrateFileCollectionInfo(row: PersistedFileCollectionInfo): FileCollectionInfo {
  return {
    collectionId: row.collectionId,
    directoryPath: row.directoryPath,
    lastSynced: row.lastSynced,
    syncState: 'synced',
    isWatching: false,
  };
}

/** What `partialize` writes: session-only fields stripped from every collection. */
export function persistableFileCollections(
  fileCollections: Record<string, FileCollectionInfo>
): Record<string, PersistedFileCollectionInfo> {
  return Object.fromEntries(
    Object.entries(fileCollections).map(([id, info]) => [id, toPersistedFileCollectionInfo(info)])
  );
}

/**
 * Rows written before the session fields stopped being persisted still carry
 * last session's syncState/isWatching/error/hasUnsavedChanges: drop them.
 */
export function hydrateFileCollections(
  fileCollections: Record<string, PersistedFileCollectionInfo> | undefined
): Record<string, FileCollectionInfo> {
  const out: Record<string, FileCollectionInfo> = {};
  for (const [id, info] of Object.entries(fileCollections ?? {})) {
    out[id] = hydrateFileCollectionInfo(info);
  }
  return out;
}

interface PersistedFileCollectionSlice {
  fileCollections: Record<string, FileCollectionInfo>;
  defaultDirectory: string | null;
}

/** Persist options for `useFileCollectionStore`: session fields are neither written nor restored. */
export function fileCollectionPersistOptions<S extends PersistedFileCollectionSlice>() {
  const options = createPersistedStore<S>({
    store: 'fileCollections',
    persistName: 'file-collection-storage',
    version: 1,
    steps: [],
    partialize: (state) => ({
      fileCollections: persistableFileCollections(state.fileCollections),
      defaultDirectory: state.defaultDirectory,
    }),
  });
  const baseMerge = options.merge;
  return {
    ...options,
    merge: (persisted: unknown, current: S): S => {
      const merged = baseMerge ? baseMerge(persisted, current) : current;
      if (merged === current) return merged;
      return { ...merged, fileCollections: hydrateFileCollections(merged.fileCollections) };
    },
  };
}
