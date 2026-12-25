import type { GitMergeConflictDetail } from '@shared/git-types';
import type { FileCollectionInfo } from '../useFileCollectionStore';

/** A question about two versions of a folder collection that the user has to answer. */
export interface ConflictState {
  collectionId: string;
  itemId?: string;
  itemName: string;
  filePath: string;
  localModified: number;
  externalModified: number;
  message?: string;
  /**
   * Folder sync (ADR 0047): per-file structured conflicts from a cloud-drive
   * conflict copy or a diverged external edit, resolved with the 3-way merge UI.
   */
  syncConflicts?: GitMergeConflictDetail[];
  /** Folder sync: not auto-merged because unsaved secrets exist only in memory. */
  unsavedSecrets?: boolean;
  /** Nothing says that a file changed: the app closed before its own edits were saved. */
  unsavedOnly?: boolean;
  /** The dialog was closed without an answer. The sidebar offers it again. */
  hidden?: boolean;
  /** 'git': an in-app git operation already changed the files on disk. */
  origin?: 'external' | 'git';
}

export const RESOLVE_CONFLICT_FIRST =
  'The files changed on disk; resolve the conflict in Restura first';

export const FIND_FOLDER_FIRST =
  'The folder was missing. Choose Check again or Locate… below the collection first';

/**
 * Why the collection may not be saved over what is in its folder now. A folder that
 * was missing may be back with what others changed: finding it (`relinkFolder`) asks.
 */
export function saveBlocker(info: FileCollectionInfo): string | null {
  if (info.folderMissing) return FIND_FOLDER_FIRST;
  return info.syncState === 'conflict' ? RESOLVE_CONFLICT_FIRST : null;
}
