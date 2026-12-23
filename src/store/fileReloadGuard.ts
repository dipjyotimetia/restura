import { isGitOpActive } from './lib/gitOpMarker';
import type { ConflictState, FileCollectionInfo, FileSyncUiState } from './useFileCollectionStore';

/** Sync states that mean in-memory edits are not (yet) on disk. */
const UNSAVED_STATES: ReadonlySet<FileSyncUiState> = new Set(['modified', 'loading', 'conflict']);

/** True when the collection mirrors disk: no unsaved edits, no conflict, no pending save. */
export function isCleanFileCollection(info: FileCollectionInfo | undefined): boolean {
  return info !== undefined && !UNSAVED_STATES.has(info.syncState) && !info.hasUnsavedChanges;
}

function findFileCollectionByDirectory(
  fileCollections: Record<string, FileCollectionInfo>,
  directoryPath: string
): FileCollectionInfo | undefined {
  return Object.values(fileCollections).find((info) => info.directoryPath === directoryPath);
}

/** Whether the collection registered for `directoryPath` mirrors disk. */
export function isDirClean(
  fileCollections: Record<string, FileCollectionInfo>,
  directoryPath: string
): boolean {
  return isCleanFileCollection(findFileCollectionByDirectory(fileCollections, directoryPath));
}

interface ConflictSink {
  addConflict: (conflict: ConflictState) => void;
  updateSyncState: (collectionId: string, state: FileSyncUiState, error?: string) => void;
}

/**
 * A reload finished after the user edited the collection: keep the edit, mark
 * the collection conflicted, and report the load as not applied.
 */
export function raiseReloadConflict(
  store: ConflictSink,
  info: FileCollectionInfo,
  directoryPath: string
): { success: false; error: string } {
  store.addConflict({
    collectionId: info.collectionId,
    itemName: directoryPath.split(/[\\/]/).pop() || 'Unknown',
    filePath: directoryPath,
    localModified: info.lastSynced,
    externalModified: Date.now(),
    message: 'Files changed externally while this collection has unsaved local changes',
    // Git rewrote the files mid-load: Keep local must not re-save over them.
    ...(isGitOpActive(directoryPath) ? { origin: 'git' as const } : {}),
  });
  store.updateSyncState(info.collectionId, 'conflict');
  return { success: false, error: 'Collection was edited while reloading; resolve the conflict' };
}
