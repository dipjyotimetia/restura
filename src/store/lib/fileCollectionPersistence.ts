import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { isCleanFileCollection } from '../fileReloadGuard';
import { useCollectionStore } from '../useCollectionStore';
import type { ConflictState, FileCollectionInfo, FileSyncUiState } from '../useFileCollectionStore';
import { type FolderStatus, noteRestoredItems, readFolderStatus } from './folderStatus';

/**
 * The durable part of a file collection's info: its identity, last sync time,
 * and whether the app held edits that were not on disk when it was written.
 */
type PersistedFileCollectionInfo = Pick<
  FileCollectionInfo,
  'collectionId' | 'directoryPath' | 'lastSynced' | keyof FolderStatus
> & {
  /** Edits not yet on disk (modified, saving, conflict or failed save). */
  unsaved?: true;
};

/**
 * `syncState`, `isWatching`, `error` and `hasUnsavedChanges` describe this
 * session only, so they are not persisted. What is persisted is one marker,
 * `unsaved`, for a collection whose in-app copy was not on disk.
 *
 * On restart `restoreFileCollectionWatchers` reloads a clean collection from
 * disk (disk is authoritative for it), and `startWatching` sets `isWatching`
 * from the real watcher. Hydrating clean rows as clean also means an edit made
 * *while* that reload runs is caught by the reload guard as a conflict instead
 * of being overwritten. A row with the `unsaved` marker hydrates as modified,
 * and the restore raises a conflict for it instead of reloading over the edits
 * (the user picks Keep local or Load external).
 */
export function toPersistedFileCollectionInfo(
  info: FileCollectionInfo
): PersistedFileCollectionInfo {
  return {
    collectionId: info.collectionId,
    directoryPath: info.directoryPath,
    lastSynced: info.lastSynced,
    ...readFolderStatus(info),
    ...(isCleanFileCollection(info) ? {} : { unsaved: true as const }),
  };
}

/** Rebuild a runtime info from a persisted row, dropping stale session fields older rows carry. */
export function hydrateFileCollectionInfo(row: PersistedFileCollectionInfo): FileCollectionInfo {
  return {
    collectionId: row.collectionId,
    directoryPath: row.directoryPath,
    lastSynced: row.lastSynced,
    syncState: row.unsaved === true ? 'modified' : 'synced',
    isWatching: false,
    ...readFolderStatus(row),
    ...(row.unsaved === true ? { hasUnsavedChanges: true } : {}),
  };
}

export const UNSAVED_AT_LAUNCH_MESSAGE =
  'This collection has changes that are not saved to its folder (Restura closed before they ' +
  'were saved, or another window holds them). Keep local saves them to the folder; Load ' +
  'external replaces them with the files on disk.';

interface ConflictSink {
  addConflict: (conflict: ConflictState) => void;
  updateSyncState: (collectionId: string, state: FileSyncUiState, error?: string) => void;
}

/**
 * Restore of a row that hydrated with the `unsaved` marker: keep the in-app
 * copy (never reload over it) and raise a conflict, so the user picks Keep
 * local (save it to the folder) or Load external. Returns false, raising
 * nothing, for a clean row or one whose collection is gone (that one reloads).
 */
export function keepUnsavedAtLaunch(store: ConflictSink, info: FileCollectionInfo): boolean {
  const collection = useCollectionStore.getState().getCollectionById(info.collectionId);
  if (collection) noteRestoredItems(collection, info);
  if (!collection || isCleanFileCollection(info)) return false;
  store.addConflict({
    collectionId: info.collectionId,
    itemName: info.directoryPath.split(/[\\/]/).pop() || 'Unknown',
    filePath: info.directoryPath,
    localModified: info.lastSynced,
    externalModified: Date.now(),
    message: UNSAVED_AT_LAUNCH_MESSAGE,
    unsavedOnly: true,
  });
  store.updateSyncState(info.collectionId, 'conflict');
  return true;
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
 * last session's syncState/isWatching/error/hasUnsavedChanges: drop them (only
 * the `unsaved` marker is read back).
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
