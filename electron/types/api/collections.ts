import type { GitConflictResolution, GitMergeConflictDetail } from '@shared/git-types';
import type { UnreadableFile } from '@shared/opencollection/unreadable-files';

export interface FolderSyncConflictsEvent {
  directoryPath: string;
  conflicts: GitMergeConflictDetail[];
}

export interface FileChangedEvent {
  type: 'modified' | 'added' | 'deleted';
  filePath: string;
  directoryPath: string;
  lastModified?: number;
}

export interface CollectionFolderStatus {
  /** Item id to its file, relative to the folder. */
  itemFiles?: Record<string, string>;
  /** Files Restura could not read, and so neither shows nor writes. */
  unreadableFiles?: UnreadableFile[];
}

export interface ElectronCollectionsAPI {
  loadFromDirectory: (
    path: string
  ) => Promise<
    CollectionFolderStatus & {
      success: boolean;
      collection?: unknown;
      error?: string;
      /** The folder is not there (any more). */
      missing?: true;
    }
  >;
  saveToDirectory: (
    collection: unknown,
    path: string,
    /** What this window last knew about the folder, so a save spares what it never saw. */
    view?: { itemFiles: Record<string, string>; unreadable: string[]; isOpen?: boolean }
  ) => Promise<
    CollectionFolderStatus & {
      success: boolean;
      error?: string;
      /** The folder is not there (any more). */
      missing?: true;
      /** Ids of items that were not written because their file cannot be read. */
      heldItems?: string[];
      /** Files that have other content now, relative to the folder. */
      rewrittenFiles?: string[];
      /** Present when the save left something out. Item names only, never values. */
      redactions?: {
        credentialsRemovedFrom: string[];
        addressesBlankedIn: string[];
        /** Their file held a credential, which this save took out. */
        removedFromFile?: string[];
      };
    }
  >;
  /**
   * Write a directory export (Bruno / Postman v3) under `path`. With
   * `replace`, files matching the export layout inside `<path>/<subdir>` are
   * deleted first (never anything else, never through symlinks).
   */
  saveBrunoToDirectory: (
    entries: Array<{ relativePath: string; content: string }>,
    path: string,
    options?: { replace?: { layout: 'postman-v3' | 'bruno'; subdir: string } }
  ) => Promise<{ success: boolean; error?: string }>;
  /** Whether `<path>/<childName>` exists and is non-empty (no symlink is followed). */
  inspectExportTarget: (
    path: string,
    childName: string
  ) => Promise<{ exists: boolean; nonEmpty: boolean }>;
  watchDirectory: (path: string) => Promise<{ success: boolean; error?: string; missing?: true }>;
  unwatchDirectory: (path: string) => Promise<{ success: boolean; error?: string }>;
  selectDirectory: () => Promise<{ canceled: boolean; filePaths?: string[] }>;
  /** Open a collection's folder, or show one file of it in its folder. */
  openInExplorer: (path: string) => Promise<{ success: boolean; error?: string }>;
  getFileInfo: (
    filePath: string
  ) => Promise<{ exists: boolean; lastModified?: number; size?: number; error?: string }>;
  onFileChanged: (callback: (event: FileChangedEvent) => void) => () => void;
  /**
   * Collection sync gate (ADR 0047): tell main the user's opt-in
   * (settings.collectionSync.enabled) and the collections.sync kill switch.
   * Main refuses folder sync, git Sync and bucket sync while it is closed.
   */
  setSyncGate: (state: { optIn: boolean; flag: boolean }) => Promise<{ ok: true }>;
  /** Folder sync (ADR 0047): enable conflict-copy detection and base snapshots for a directory. */
  setFolderSync: (
    directoryPath: string,
    enabled: boolean,
    /** The renderer mirrors disk, so disk becomes the base snapshot. */
    rendererClean?: boolean
  ) => Promise<{ success: boolean; error?: string; copiesFound?: number }>;
  /**
   * 3-way merge unsaved local state with external changes, in memory. Nothing
   * is written; `merged` returns the collection for the renderer to apply.
   */
  mergeExternal: (
    collection: unknown,
    directoryPath: string,
    /** The file of each item, as the last load or save gave it. */
    itemFiles?: Record<string, string>
  ) => Promise<
    | {
        success: true;
        status: 'unchanged' | 'merged' | 'conflicts';
        collection?: unknown;
        itemFiles?: Record<string, string>;
        conflictPaths?: string[];
        /** Acknowledge with ackMergeExternal once `collection` is adopted. */
        mergeId?: string;
      }
    | { success: false; error: string }
  >;
  /** The renderer adopted merge `mergeId`: its disk versions become the renderer's own. */
  ackMergeExternal: (
    directoryPath: string,
    mergeId: string
  ) => Promise<{ success: boolean; error?: string }>;
  resolveSyncConflict: (
    directoryPath: string,
    /** `keep-both`: not a conflict; the copy becomes its own request. */
    resolution: GitConflictResolution | { conflictId: string; kind: 'keep-both' }
  ) => Promise<{ success: boolean; error?: string; remaining?: number }>;
  onSyncConflicts: (callback: (event: FolderSyncConflictsEvent) => void) => () => void;
}
