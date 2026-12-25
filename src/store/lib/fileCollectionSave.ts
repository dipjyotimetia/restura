import { isCleanFileCollection } from '../fileReloadGuard';
import { useCollectionStore } from '../useCollectionStore';
import {
  type FileCollectionInfo,
  syncFileCollection,
  useFileCollectionStore,
} from '../useFileCollectionStore';
import { RESOLVE_CONFLICT_FIRST } from './conflictState';

export function fileCollectionName(info: FileCollectionInfo): string {
  const collection = useCollectionStore.getState().getCollectionById(info.collectionId);
  return collection?.name || info.directoryPath.split(/[\\/]/).pop() || info.directoryPath;
}

/**
 * Save one folder-backed collection through the normal save path. A conflicted
 * collection is not saved over the files on disk: the user resolves it first.
 * Returns the error, or null once it is on disk. Never rejects.
 */
export async function saveFileCollection(info: FileCollectionInfo): Promise<string | null> {
  if (info.syncState === 'conflict') {
    return RESOLVE_CONFLICT_FIRST;
  }
  try {
    const result = await syncFileCollection(info.collectionId);
    return result.success ? null : (result.error ?? 'Save failed');
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The folder-backed collection at `directoryPath`, when its in-app copy is not on disk. */
export function findUnsavedAt(
  fileCollections: Record<string, FileCollectionInfo>,
  directoryPath: string | null
): FileCollectionInfo | undefined {
  const info = Object.values(fileCollections).find((c) => c.directoryPath === directoryPath);
  return info && !isCleanFileCollection(info) ? info : undefined;
}

/** Put the edits of the collection at `directoryPath` on disk, if it has any. */
export async function saveUnsavedAt(directoryPath: string | null): Promise<string | null> {
  const info = findUnsavedAt(useFileCollectionStore.getState().fileCollections, directoryPath);
  return info ? saveFileCollection(info) : null;
}
