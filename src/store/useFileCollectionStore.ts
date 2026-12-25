/**
 * File Collection Store
 *
 * Manages Git-native collections stored as YAML files on disk.
 * Works alongside useCollectionStore to sync changes to the file system.
 */

import { SyncChannelInUseError } from '@shared/sync/types';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isElectron } from '@/lib/shared/platform';
import type { Collection } from '@/types';
import type { ElectronAPI } from '../../electron/types/electron-api';
import {
  isCleanFileCollection,
  isDirClean,
  raiseReloadConflict,
  waitsOnCopyOnly,
} from './fileReloadGuard';
import { adoptReloadedCollection } from './lib/adoptReloadedCollection';
import { whenCollectionSyncGateReady } from './lib/collectionSyncGate';
import { type ConflictState, saveBlocker } from './lib/conflictState';
import { fileCollectionPersistOptions, keepUnsavedAtLaunch } from './lib/fileCollectionPersistence';
import {
  type FolderStatus,
  findFixedUnderEdit,
  findHeldEdits,
  folderView,
  forgetItems,
  hasFixedFiles,
  noteLoadedItems,
  noteSavedItems,
  notifyHeldEdits,
  notifyNewlyUnreadable,
  withUnreadable,
} from './lib/folderStatus';
import { createFolderSyncActions } from './lib/folderSyncActions';
import {
  forgetSecretsOnDisk,
  hasLocalOnlySecrets,
  noteRewrittenFiles,
  readSecretsOnDisk,
} from './lib/localOnlySecrets';
import {
  loadOwsWorkspaceForCollection,
  saveOwsWorkspaceForCollection,
  workflowArtifactsChanged,
  workflowReloadCollections,
} from './lib/owsWorkspaceFiles';
import { runInTurn } from './lib/runInTurn';
import { notifySaveRedactions } from './lib/saveRedactionNotice';
import { whenSettingsHydrated } from './lib/whenSettingsHydrated';
import { useCollectionStore } from './useCollectionStore';
import { useWorkflowStore } from './useWorkflowStore';

// Runtime UI sync state (distinct from the persisted file `SyncState` in
// shared/collections/legacy-file-schema.ts, which tracks git file states like 'new'/'deleted').
export type FileSyncUiState = 'synced' | 'modified' | 'conflict' | 'loading' | 'error';

export { FOLDER_SYNC_CONFLICT_ID } from './lib/folderSyncActions';
export type { ConflictState };

// File collection metadata
export interface FileCollectionInfo extends FolderStatus {
  collectionId: string;
  directoryPath: string;
  syncState: FileSyncUiState;
  lastSynced: number;
  isWatching: boolean;
  error?: string;
  /** In-memory edits not on disk that `syncState` can't show (an `error` after a failed save or edit). */
  hasUnsavedChanges?: boolean;
  /** The folder is not there: moved, deleted, or on a drive that is not connected. */
  folderMissing?: boolean;
  /** Main could not turn folder sync on; only a successful enable clears it. */
  folderSyncError?: string;
}

interface FileCollectionState {
  fileCollections: Record<string, FileCollectionInfo>;

  conflicts: ConflictState[];

  defaultDirectory: string | null;

  // Actions
  registerFileCollection: (collectionId: string, directoryPath: string) => void;
  unregisterFileCollection: (collectionId: string) => void;
  updateSyncState: (collectionId: string, state: FileSyncUiState, error?: string) => void;
  markAsSynced: (collectionId: string) => void;
  setWatching: (collectionId: string, isWatching: boolean) => void;
  markUnsavedChanges: (collectionId: string) => void;
  setFolderSyncError: (collectionId: string, error: string | undefined) => void;
  setFolderStatus: (collectionId: string, status: FolderStatus) => void;
  markFolderMissing: (collectionId: string) => void;
  addConflict: (conflict: ConflictState) => void;
  removeConflict: (collectionId: string, itemId?: string) => void;
  clearConflicts: (collectionId: string) => void;
  setDefaultDirectory: (directory: string | null) => void;
  isFileCollection: (collectionId: string) => boolean;
  getFileInfo: (collectionId: string) => FileCollectionInfo | undefined;
}

export const useFileCollectionStore = create<FileCollectionState>()(
  persist(
    (set, get) => ({
      fileCollections: {},
      conflicts: [],
      defaultDirectory: null,

      // (Re)registration means memory mirrors disk: earlier conflicts are moot.
      registerFileCollection: (collectionId, directoryPath) =>
        set((state) => ({
          conflicts: state.conflicts.filter((c) => c.collectionId !== collectionId),
          fileCollections: {
            ...state.fileCollections,
            [collectionId]: {
              collectionId,
              directoryPath,
              syncState: 'synced',
              lastSynced: Date.now(),
              isWatching: false,
            },
          },
        })),

      unregisterFileCollection: (collectionId) => {
        forgetItems(collectionId);
        forgetSecretsOnDisk(collectionId);
        set((state) => {
          const { [collectionId]: _, ...rest } = state.fileCollections;
          return {
            fileCollections: rest,
            conflicts: state.conflicts.filter((c) => c.collectionId !== collectionId),
          };
        });
      },

      updateSyncState: (collectionId, syncState, error) =>
        set((state) => {
          const existing = state.fileCollections[collectionId];
          if (!existing) return state;
          return {
            fileCollections: {
              ...state.fileCollections,
              [collectionId]: {
                ...existing,
                syncState,
                error,
                // A save starts: it covers every edit so far, so only later ones count.
                ...(syncState === 'loading' ? { hasUnsavedChanges: undefined } : {}),
              },
            },
          };
        }),

      markAsSynced: (collectionId) =>
        set((state) => {
          const existing = state.fileCollections[collectionId];
          // Gone since the save: what is there once it is found again has to be looked at.
          if (!existing || existing.folderMissing) return state;
          // Edited while the save ran (see markLocalEdit): those edits are not on disk.
          const editedDuringSave = existing.syncState === 'loading' && existing.hasUnsavedChanges;
          return {
            fileCollections: {
              ...state.fileCollections,
              [collectionId]: {
                ...existing,
                // Saved, but folder sync is still off in main: keep saying so.
                syncState: existing.folderSyncError
                  ? 'error'
                  : editedDuringSave
                    ? 'modified'
                    : 'synced',
                lastSynced: Date.now(),
                error: existing.folderSyncError,
                hasUnsavedChanges: editedDuringSave ? true : undefined,
              },
            },
          };
        }),

      setWatching: (collectionId, isWatching) =>
        set((state) => {
          const existing = state.fileCollections[collectionId];
          if (!existing) return state;
          return {
            fileCollections: {
              ...state.fileCollections,
              [collectionId]: {
                ...existing,
                isWatching,
              },
            },
          };
        }),

      markUnsavedChanges: (collectionId) =>
        set((state) => {
          const existing = state.fileCollections[collectionId];
          if (!existing || existing.hasUnsavedChanges) return state;
          const next = { ...existing, hasUnsavedChanges: true };
          return { fileCollections: { ...state.fileCollections, [collectionId]: next } };
        }),

      setFolderSyncError: (collectionId, folderSyncError) =>
        set((state) => {
          const existing = state.fileCollections[collectionId];
          if (!existing) return state;
          const next = { ...existing, folderSyncError };
          return { fileCollections: { ...state.fileCollections, [collectionId]: next } };
        }),

      setFolderStatus: (collectionId, status) =>
        set((state) => {
          const existing = state.fileCollections[collectionId];
          if (!existing) return state;
          const next = { ...existing, ...status };
          const collection = useCollectionStore.getState().getCollectionById(collectionId);
          if (collection) next.heldEdits = findHeldEdits(collection, next);
          return { fileCollections: { ...state.fileCollections, [collectionId]: next } };
        }),

      // No question about versions can be answered now: finding the folder comes first.
      markFolderMissing: (collectionId) =>
        set((state) => {
          const existing = state.fileCollections[collectionId];
          if (!existing) return state;
          const isUnsaved = !isCleanFileCollection(existing);
          const next: FileCollectionInfo = {
            ...existing,
            folderMissing: true,
            isWatching: false,
            syncState: 'error',
            error: 'The folder is missing',
            ...(isUnsaved && { hasUnsavedChanges: true }),
          };
          return {
            conflicts: state.conflicts.filter((c) => c.collectionId !== collectionId),
            fileCollections: { ...state.fileCollections, [collectionId]: next },
          };
        }),

      addConflict: (conflict) =>
        set((state) => ({
          conflicts: [
            ...state.conflicts.filter(
              (c) => !(c.collectionId === conflict.collectionId && c.itemId === conflict.itemId)
            ),
            conflict,
          ],
        })),

      removeConflict: (collectionId, itemId) =>
        set((state) => ({
          conflicts: state.conflicts.filter(
            (c) =>
              !(c.collectionId === collectionId && (itemId === undefined || c.itemId === itemId))
          ),
        })),

      clearConflicts: (collectionId) =>
        set((state) => ({
          conflicts: state.conflicts.filter((c) => c.collectionId !== collectionId),
        })),

      setDefaultDirectory: (directory) => set({ defaultDirectory: directory }),

      isFileCollection: (collectionId) => collectionId in get().fileCollections,

      getFileInfo: (collectionId) => get().fileCollections[collectionId],
    }),
    fileCollectionPersistOptions<FileCollectionState>()
  )
);

function getElectronCollections(): ElectronAPI['collections'] | null {
  if (typeof window !== 'undefined' && window.electron?.collections) {
    return window.electron.collections;
  }
  return null;
}

export { reconcileCollectionIds } from './lib/reconcileCollectionIds';
export { isElectron as isElectronEnvironment };

async function watchFolder(
  electron: ElectronAPI['collections'],
  collectionId: string,
  directoryPath: string
): Promise<boolean> {
  const result = await electron.watchDirectory(directoryPath);
  const watching = result?.success !== false;
  const fileStore = useFileCollectionStore.getState();
  if (result?.missing) fileStore.markFolderMissing(collectionId);
  else fileStore.setWatching(collectionId, watching);
  return watching;
}

/**
 * Register a main-process file watcher for a collection directory and reflect
 * the result in the store. The active-watcher set IS the git allowlist (see
 * `restoreFileCollectionWatchers`), so `isWatching` tracks whether the watch
 * actually took. Rejects only if the IPC invoke itself fails.
 */
export async function startWatching(collectionId: string, directoryPath: string): Promise<void> {
  const electron = getElectronCollections();
  if (!electron || !(await watchFolder(electron, collectionId, directoryPath))) return;
  // The opt-in lives in settings: never decide from the pre-hydration default.
  await whenSettingsHydrated();
  // Main's sync gate starts closed: never ask it to enable before the first push.
  if (isFolderSyncActive()) await whenCollectionSyncGateReady();
  if (isFolderSyncActive()) {
    const info = useFileCollectionStore.getState().fileCollections[collectionId];
    const clean = isCleanFileCollection(info);
    const enabled = await electron.setFolderSync?.(directoryPath, true, clean);
    if (info && enabled && !enabled.success) reportEnableFailure(info, enabled.error);
    else if (enabled?.success) clearEnableFailure(collectionId);
    // A copy that landed while the app was closed loaded as a duplicate: reload gated.
    if (clean && info && (enabled?.copiesFound ?? 0) > 0) await reloadUnlessLocalSecrets(info);
  }
}

const folderSync = createFolderSyncActions({
  getElectron: () => getElectronCollections(),
  getFileStore: () => useFileCollectionStore.getState(),
  reload: (directoryPath) => loadCollectionFromDirectory(directoryPath),
});
export const { isFolderSyncActive, applyFolderSyncSetting, resolveFolderSyncConflict } = folderSync;
/** The "Open folder" action: guarded when the folder is already open (see reopenDirectory). */
export const openCollectionFromDirectory = folderSync.reopenDirectory;
const { showFolderSyncConflicts, mergeExternalIntoDirty, raiseDirtyConflict } = folderSync;
const { reloadUnlessLocalSecrets, reportEnableFailure, clearEnableFailure, applyGitChange } =
  folderSync;

/**
 * Reload after an in-app git operation changed the files (checkout, pull,
 * merge, Sync). Never silently drops secret values that exist only in memory:
 * those get the keep-local / load-external dialog, worded for git. The raw
 * load stays for first open, watcher restore and the dialog's Load external.
 */
export async function reloadAfterGitChange(
  directoryPath: string,
  worktreeChanged: boolean
): Promise<{ success: boolean; error?: string }> {
  // Git changed nothing on disk (up-to-date Sync, push only): nothing to reload or ask.
  if (!worktreeChanged) return { success: true };
  const info = Object.values(useFileCollectionStore.getState().fileCollections).find(
    (candidate) => candidate.directoryPath === directoryPath
  );
  if (!info) return loadCollectionFromDirectory(directoryPath);
  return applyGitChange(info);
}

export async function loadCollectionFromDirectory(directoryPath: string): Promise<{
  success: boolean;
  collection?: Collection;
  error?: string;
}> {
  const electron = getElectronCollections();
  if (!electron) {
    return { success: false, error: 'File collections only available in Electron' };
  }

  // Started clean: an edit made during the load raises a conflict, not an overwrite.
  const startedClean = isDirClean(useFileCollectionStore.getState().fileCollections, directoryPath);

  const result = await electron.loadFromDirectory(directoryPath);
  if (result.success && result.collection) {
    const collection = result.collection as Collection;

    // The main process mints a fresh collection id on every load, so the upsert
    // below can't match an already-open collection by id alone — it would always
    // take the `addCollection` branch. A file collection's identity is its
    // directory, so reuse the id already registered for this directory (if any).
    // Without this, every reload (ConflictDialog "Load external", post-checkout
    // reload) duplicates the collection in the sidebar and orphans the prior
    // fileCollections entry.
    const fileStore = useFileCollectionStore.getState();
    const existing = Object.values(fileStore.fileCollections).find(
      (info) => info.directoryPath === directoryPath
    );
    if (startedClean && existing && !isCleanFileCollection(existing))
      return raiseReloadConflict(fileStore, existing, directoryPath);
    if (existing) collection.id = existing.collectionId;
    const noteSecretsOnDisk = readSecretsOnDisk(collection);

    // Upsert into the collection store. This is also the reload primitive
    // (ConflictDialog "Load external", post-checkout reload), so it MUST replace
    // an existing collection rather than append — `addCollection` appends, which
    // would duplicate the collection in the sidebar on every reload.
    const collectionStore = useCollectionStore.getState();
    const openCollection = collectionStore.getCollectionById(collection.id);
    const { unreadableFiles = [] } = result;
    let { itemFiles = {} } = result;
    if (openCollection) {
      itemFiles = adoptReloadedCollection(openCollection, collection, {
        previous: existing?.itemFiles ?? {},
        loaded: itemFiles,
        unreadable: unreadableFiles,
      });
    } else {
      collectionStore.addCollection(collection);
    }
    noteSecretsOnDisk();
    noteLoadedItems(useCollectionStore.getState().getCollectionById(collection.id), {
      itemFiles,
      unreadableFiles,
    });

    fileStore.registerFileCollection(collection.id, directoryPath);
    fileStore.setFolderStatus(collection.id, { itemFiles, unreadableFiles });
    notifyNewlyUnreadable(collection, existing?.unreadableFiles, unreadableFiles);
    // An edit kept from a file that is still broken is on no disk yet.
    const loaded = fileStore.getFileInfo(collection.id);
    if (loaded && Object.values(loaded.heldEdits ?? {}).includes(true)) markLocalEdit(loaded);

    // Start watching (the active-watcher set is the git allowlist).
    await startWatching(collection.id, directoryPath);

    try {
      await loadOwsWorkspaceForCollection(directoryPath, collection.id);
    } catch (error) {
      fileStore.updateSyncState(
        collection.id,
        'error',
        error instanceof Error ? error.message : String(error)
      );
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }

    return { success: true, collection };
  }

  // The root document itself: an open collection stays as it is, and the notice says why.
  const open = Object.values(useFileCollectionStore.getState().fileCollections).find(
    (info) => info.directoryPath === directoryPath
  );
  if (open && result.missing) {
    useFileCollectionStore.getState().markFolderMissing(open.collectionId);
  }
  if (open && result.unreadableFiles) {
    const unreadableFiles = withUnreadable(open.unreadableFiles, result.unreadableFiles);
    useFileCollectionStore.getState().setFolderStatus(open.collectionId, { unreadableFiles });
    // Git must still work there (a paused merge is resolved in Git…), and a fix be noticed.
    if (!open.isWatching) await watchFolder(electron, open.collectionId, directoryPath);
  }
  return result as { success: boolean; error?: string };
}

type SaveToDirectoryResult = Awaited<ReturnType<ElectronAPI['collections']['saveToDirectory']>>;

export async function saveCollectionToDirectory(
  collection: Collection,
  directoryPath: string,
  keepLocal = false
): Promise<SaveToDirectoryResult> {
  const electron = getElectronCollections();
  if (!electron) {
    return { success: false, error: 'File collections only available in Electron' };
  }

  const fileStore = useFileCollectionStore.getState();
  fileStore.updateSyncState(collection.id, 'loading');

  let result: SaveToDirectoryResult;
  try {
    const view = folderView(collection, fileStore.getFileInfo(collection.id), keepLocal);
    result = await electron.saveToDirectory(collection, directoryPath, view);
  } catch (error) {
    // A rejected call must not leave the collection saving forever.
    result = { success: false, error: error instanceof Error ? error.message : String(error) };
  }
  const { itemFiles, unreadableFiles, heldItems = [] } = result;
  const notSaved = result.success ? noteSavedItems(collection, heldItems) : [];
  if (unreadableFiles) {
    const before = fileStore.getFileInfo(collection.id)?.unreadableFiles;
    notifyNewlyUnreadable(collection, before, unreadableFiles);
    fileStore.setFolderStatus(
      collection.id,
      itemFiles
        ? { itemFiles, unreadableFiles }
        : { unreadableFiles: withUnreadable(before, unreadableFiles) }
    );
  }
  if (result.success) {
    if (itemFiles) noteRewrittenFiles(collection.id, itemFiles, result.rewrittenFiles ?? []);
    fileStore.markAsSynced(collection.id);
    notifySaveRedactions(collection.id, result.redactions);
    const saved = fileStore.getFileInfo(collection.id);
    if (saved && notSaved.length > 0) {
      markLocalEdit(saved);
      notifyHeldEdits(collection.id, notSaved);
      const fixed = findFixedUnderEdit(saved);
      if (fixed) raiseDirtyConflict(saved, false, `${directoryPath}/${fixed}`);
    }
  } else if (result.missing) fileStore.markFolderMissing(collection.id);
  else saveFailed(collection.id, result.error ?? 'Save failed');

  return result;
}

/**
 * The conflict dialog's Keep local. After an in-app git operation it never
 * writes: re-saving would overwrite what git just brought in and the next Sync
 * would push that as a revert. The version stays in the app, unsaved, and a
 * later save goes through the normal save path. Otherwise it saves now.
 */
export async function keepLocalVersion(
  conflict: ConflictState
): Promise<{ success: boolean; error?: string }> {
  const store = useFileCollectionStore.getState();
  if (conflict.origin === 'git') {
    store.removeConflict(conflict.collectionId, conflict.itemId);
    store.updateSyncState(conflict.collectionId, 'modified');
    return { success: true };
  }
  const result = await syncFileCollection(conflict.collectionId, true);
  if (result.success) store.removeConflict(conflict.collectionId, conflict.itemId);
  return result.success ? { success: true } : { success: false, error: result.error };
}

/** Part of a save failed: the edits are still only in memory. */
function saveFailed(collectionId: string, cause: unknown): SyncResult {
  const error = cause instanceof Error ? cause.message : String(cause);
  const fileStore = useFileCollectionStore.getState();
  fileStore.updateSyncState(collectionId, 'error', error);
  fileStore.markUnsavedChanges(collectionId);
  return { success: false, error };
}

type SyncResult = { success: boolean; error?: string };

/**
 * Save a file collection's current state to disk. Saves of one collection take turns: a
 * second one starting mid-save would clear the marker of an edit neither has written.
 */
export function syncFileCollection(collectionId: string, keepLocal = false): Promise<SyncResult> {
  return runInTurn(collectionId, () => saveCurrentState(collectionId, keepLocal));
}

async function saveCurrentState(collectionId: string, keepLocal: boolean): Promise<SyncResult> {
  const fileInfo = useFileCollectionStore.getState().getFileInfo(collectionId);
  if (!fileInfo) {
    return { success: false, error: 'Not a file collection' };
  }
  // Only an answer to the question on screen may replace what is on disk.
  const blocker = keepLocal && !fileInfo.folderMissing ? null : saveBlocker(fileInfo);
  if (blocker) return { success: false, error: blocker };

  const collection = useCollectionStore.getState().getCollectionById(collectionId);
  if (!collection) {
    return { success: false, error: 'Collection not found' };
  }

  const result = await saveCollectionToDirectory(collection, fileInfo.directoryPath, keepLocal);
  if (!result.success) return result;
  try {
    await saveOwsWorkspaceForCollection(fileInfo.directoryPath, collectionId);
  } catch (error) {
    return saveFailed(collectionId, error);
  }
  await loadFixedFiles(collectionId);
  return result;
}

/** A file that was fixed while edits were waiting can be loaded now that they are on disk. */
async function loadFixedFiles(collectionId: string): Promise<void> {
  const info = useFileCollectionStore.getState().getFileInfo(collectionId);
  const collection = useCollectionStore.getState().getCollectionById(collectionId);
  if (!info || !collection || !isCleanFileCollection(info)) return;
  if (!hasFixedFiles(collection, info)) return;
  // A reload would drop secret values that only this window has: the notice offers it instead.
  if (!hasLocalOnlySecrets(collection)) await loadCollectionFromDirectory(info.directoryPath);
}

/**
 * Persist a localStorage-backed collection into a file directory.
 *
 * Throws `SyncChannelInUseError('s3')` for a bucket-bound collection (ADR 0047
 * invariant 5), read from main / the sync database so it holds while sync is
 * off; a failed read throws too.
 */
export async function exportCollectionToFiles(
  collectionId: string,
  directoryPath: string
): Promise<SaveToDirectoryResult> {
  const collection = useCollectionStore.getState().getCollectionById(collectionId);
  if (!collection) {
    return { success: false, error: 'Collection not found' };
  }
  const { hasBucketBinding } = await import('@/features/sync/persistedBindings');
  if (await hasBucketBinding(collectionId)) throw new SyncChannelInUseError('s3');

  const result = await saveCollectionToDirectory(collection, directoryPath);
  if (result.success) {
    const fileStore = useFileCollectionStore.getState();
    fileStore.registerFileCollection(collectionId, directoryPath);
    const { itemFiles, unreadableFiles } = result;
    fileStore.setFolderStatus(collectionId, { itemFiles, unreadableFiles });
    // Edited while the first save ran: registering must not call that edit saved.
    if (useCollectionStore.getState().getCollectionById(collectionId) !== collection) {
      fileStore.updateSyncState(collectionId, 'modified');
    }

    // Start watching (the active-watcher set is the git allowlist).
    await startWatching(collectionId, directoryPath);
    try {
      await saveOwsWorkspaceForCollection(directoryPath, collectionId);
    } catch (error) {
      return saveFailed(collectionId, error);
    }
  }

  return result;
}

/**
 * Re-register a chokidar watcher for every persisted file collection.
 *
 * The git allowlist in the main process IS the set of active watchers, and that
 * set lives only in memory — it is wiped on every app restart while the
 * collections themselves persist. Without this, after a restart every git
 * operation on a previously-opened collection fails with "Directory not allowed"
 * until the user manually re-opens the folder. Call once at startup, after the
 * store has hydrated. Idempotent: `watchDirectory` replaces any existing watcher.
 */
export async function restoreFileCollectionWatchers(): Promise<void> {
  const { fileCollections } = useFileCollectionStore.getState();
  // A collection that failed to reload must not claim "synced"; a conflict says more, keep it.
  const markFailed = (collectionId: string, message: string) => {
    const store = useFileCollectionStore.getState();
    const info = store.fileCollections[collectionId];
    if (info?.syncState === 'conflict' || info?.folderMissing) return;
    store.updateSyncState(collectionId, 'error', message);
  };
  await Promise.all(
    Object.values(fileCollections).map(async (info) => {
      try {
        // Unsaved at the last close (persisted marker): keep the edits and ask. Otherwise
        // disk is authoritative: load replaces the in-memory copy and registers the watcher.
        if (keepUnsavedAtLaunch(useFileCollectionStore.getState(), info))
          return await startWatching(info.collectionId, info.directoryPath);
        const result = await loadCollectionFromDirectory(info.directoryPath);
        if (!result.success) {
          markFailed(info.collectionId, result.error ?? 'Failed to reload collection from disk');
        }
      } catch (error) {
        markFailed(info.collectionId, error instanceof Error ? error.message : String(error));
      }
    })
  );
}

let unsubscribeCollectionChanges: (() => void) | null = null;
let unsubscribeWorkflowChanges: (() => void) | null = null;
let unsubscribeFileChanges: (() => void) | null = null;
let unsubscribeSyncConflicts: (() => void) | null = null;
const externalReloads = new Map<string, Promise<unknown>>();
const pendingExternalReloads = new Set<string>();

/** A local edit: `synced` → `modified`; in any other state that stays, and the edit is recorded. */
function markLocalEdit(info: FileCollectionInfo): void {
  const fileStore = useFileCollectionStore.getState();
  if (info.syncState === 'synced') fileStore.updateSyncState(info.collectionId, 'modified');
  else if (info.syncState !== 'modified') fileStore.markUnsavedChanges(info.collectionId);
}

export function initFileCollectionWatcher(): void {
  const electron = getElectronCollections();
  if (!electron) return;

  unsubscribeCollectionChanges?.();
  unsubscribeWorkflowChanges?.();
  unsubscribeFileChanges?.();
  unsubscribeCollectionChanges = useCollectionStore.subscribe((state, previous) => {
    const fileStore = useFileCollectionStore.getState();
    for (const info of Object.values(fileStore.fileCollections)) {
      const current = state.collections.find((collection) => collection.id === info.collectionId);
      const before = previous.collections.find((collection) => collection.id === info.collectionId);
      if (current === before || !before) continue;
      if (info.unreadableFiles?.length) fileStore.setFolderStatus(info.collectionId, {});
      markLocalEdit(info);
    }
  });
  unsubscribeWorkflowChanges = useWorkflowStore.subscribe((state, previous) => {
    const fileStore = useFileCollectionStore.getState();
    for (const info of Object.values(fileStore.fileCollections)) {
      if (
        !workflowReloadCollections.has(info.collectionId) &&
        workflowArtifactsChanged(state.workflows, previous.workflows, info.collectionId)
      ) {
        markLocalEdit(info);
      }
    }
  });

  unsubscribeSyncConflicts?.();
  unsubscribeSyncConflicts =
    electron.onSyncConflicts?.((event) => {
      const info = Object.values(useFileCollectionStore.getState().fileCollections).find(
        (candidate) => candidate.directoryPath === event.directoryPath
      );
      if (info) showFolderSyncConflicts(info, event.conflicts);
    }) ?? null;

  unsubscribeFileChanges = electron.onFileChanged((event) => {
    const fileStore = useFileCollectionStore.getState();

    // Find which collection this file belongs to
    const fileInfo = Object.values(fileStore.fileCollections).find(
      (info) => event.directoryPath === info.directoryPath
    );

    if (!fileInfo || fileInfo.folderMissing) return;
    if (event.type === 'deleted' && event.filePath === fileInfo.directoryPath) {
      fileStore.markFolderMissing(fileInfo.collectionId);
      return;
    }
    if (waitsOnCopyOnly(fileStore.conflicts, fileInfo)) return;

    // Unsaved edits (incl. an existing conflict) raise a conflict; only a
    // collection that mirrors disk may be reloaded in place.
    if (!isCleanFileCollection(fileInfo)) {
      const raiseConflict = (unsavedSecrets = false) =>
        raiseDirtyConflict(
          fileInfo,
          unsavedSecrets,
          event.filePath,
          event.lastModified || Date.now()
        );
      // Folder sync: try a per-file 3-way merge first; fall back to the old choice.
      if (isFolderSyncActive() && fileInfo.syncState !== 'conflict') {
        void mergeExternalIntoDirty(fileInfo)
          .then((outcome) => {
            if (outcome !== 'merged') raiseConflict(outcome === 'local-secrets');
          })
          .catch(() => raiseConflict());
        return;
      }
      raiseConflict();
      return;
    }

    // A clean collection can be safely reloaded in place. Coalesce bursts from
    // multi-file git checkouts into one reload per collection.
    if (externalReloads.has(fileInfo.collectionId)) {
      pendingExternalReloads.add(fileInfo.collectionId);
      return;
    }

    // Never reload over secret values that exist only in memory: ask instead.
    const scheduleReload = () =>
      reloadUnlessLocalSecrets(fileInfo, event.filePath)
        .then((result) => {
          const info = useFileCollectionStore.getState().getFileInfo(fileInfo.collectionId);
          if (!result.success && !info?.folderMissing) {
            fileStore.updateSyncState(fileInfo.collectionId, 'error', result.error);
          }
        })
        .catch((error: unknown) => {
          fileStore.updateSyncState(
            fileInfo.collectionId,
            'error',
            error instanceof Error ? error.message : String(error)
          );
        })
        .finally(() => {
          externalReloads.delete(fileInfo.collectionId);
          if (pendingExternalReloads.delete(fileInfo.collectionId)) {
            const nextReload = scheduleReload();
            externalReloads.set(fileInfo.collectionId, nextReload);
          }
        });
    const reload = scheduleReload();
    externalReloads.set(fileInfo.collectionId, reload);
  });
}

export function cleanupFileCollectionWatcher(): void {
  unsubscribeCollectionChanges?.();
  unsubscribeCollectionChanges = null;
  unsubscribeWorkflowChanges?.();
  unsubscribeWorkflowChanges = null;
  unsubscribeFileChanges?.();
  unsubscribeFileChanges = null;
  unsubscribeSyncConflicts?.();
  unsubscribeSyncConflicts = null;
  externalReloads.clear();
  pendingExternalReloads.clear();
}
