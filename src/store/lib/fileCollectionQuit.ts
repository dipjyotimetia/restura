/**
 * Quit handshake (desktop), renderer side: the main process asks before the
 * app quits or the last window closes (electron/main/lifecycle/quit-guard.ts).
 * These helpers report and settle folder-backed collections whose in-app copy
 * is not on disk.
 */

import { isCleanFileCollection } from '../fileReloadGuard';
import { useCollectionStore } from '../useCollectionStore';
import {
  type FileCollectionInfo,
  syncFileCollection,
  useFileCollectionStore,
} from '../useFileCollectionStore';

export interface UnsavedFileCollection {
  collectionId: string;
  name: string;
  directoryPath: string;
}

export interface FileCollectionSaveFailure {
  collectionId: string;
  name: string;
  error: string;
}

function displayName(info: FileCollectionInfo): string {
  const collection = useCollectionStore.getState().getCollectionById(info.collectionId);
  return collection?.name || info.directoryPath.split(/[\\/]/).pop() || info.directoryPath;
}

function unsavedInfos(): FileCollectionInfo[] {
  return Object.values(useFileCollectionStore.getState().fileCollections).filter(
    (info) => !isCleanFileCollection(info)
  );
}

function anySaveRunning(): boolean {
  const infos = Object.values(useFileCollectionStore.getState().fileCollections);
  return infos.some((info) => info.syncState === 'loading');
}

/**
 * Wait (at most `timeoutMs`) for saves and reloads already running to finish,
 * so a save that is about to land is not reported as unsaved. Never rejects.
 */
export function whenFileCollectionSavesSettled(timeoutMs = 1500): Promise<void> {
  if (!anySaveRunning()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    const unsubscribe = useFileCollectionStore.subscribe(() => {
      if (!anySaveRunning()) finish();
    });
  });
}

/** Folder-backed collections whose in-app copy is not on disk (any non-clean state). */
export function listUnsavedFileCollections(): UnsavedFileCollection[] {
  return unsavedInfos().map((info) => ({
    collectionId: info.collectionId,
    name: displayName(info),
    directoryPath: info.directoryPath,
  }));
}

/**
 * Save every unsaved folder-backed collection through the normal save path.
 * A conflicted collection is not saved over the files on disk: it is reported
 * as failed so the user resolves it in the app. Returns one entry per failure.
 */
export async function saveUnsavedFileCollections(): Promise<FileCollectionSaveFailure[]> {
  const failures = await Promise.all(
    unsavedInfos().map(async (info): Promise<FileCollectionSaveFailure | null> => {
      const name = displayName(info);
      if (info.syncState === 'conflict') {
        return {
          collectionId: info.collectionId,
          name,
          error: 'The files changed on disk; resolve the conflict in Restura first',
        };
      }
      try {
        const result = await syncFileCollection(info.collectionId);
        return result.success
          ? null
          : { collectionId: info.collectionId, name, error: result.error ?? 'Save failed' };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { collectionId: info.collectionId, name, error: message };
      }
    })
  );
  return failures.filter((failure): failure is FileCollectionSaveFailure => failure !== null);
}

/**
 * The user chose Don't Save at quit: forget that the folder-backed collections
 * differ from disk, so the next launch reloads them from their folders (disk
 * wins) instead of raising the unsaved-changes conflict.
 */
export function discardUnsavedFileCollections(): void {
  useFileCollectionStore.setState((state) => {
    const discarded = new Set<string>();
    const fileCollections = { ...state.fileCollections };
    for (const [id, info] of Object.entries(fileCollections)) {
      if (isCleanFileCollection(info)) continue;
      discarded.add(info.collectionId);
      fileCollections[id] = {
        ...info,
        syncState: info.folderSyncError ? 'error' : 'synced',
        error: info.folderSyncError,
        hasUnsavedChanges: undefined,
      };
    }
    if (discarded.size === 0) return state;
    return {
      fileCollections,
      conflicts: state.conflicts.filter((c) => !discarded.has(c.collectionId)),
    };
  });
}
