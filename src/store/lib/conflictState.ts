import type { GitMergeConflictDetail } from '@shared/git-types';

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
