/**
 * File Collection Store
 *
 * Manages Git-native collections stored as YAML files on disk.
 * Works alongside useCollectionStore to sync changes to the file system.
 */

import type { GitMergeConflictDetail } from '@shared/git-types';
import { SyncChannelInUseError } from '@shared/sync/types';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isElectron } from '@/lib/shared/platform';
import type { Collection } from '@/types';
import type { ElectronAPI } from '../../electron/types/electron-api';
import { isCleanFileCollection, isDirClean, raiseReloadConflict } from './fileReloadGuard';
import { whenCollectionSyncGateReady } from './lib/collectionSyncGate';
import { diskReloadUpdates } from './lib/diskReloadUpdates';
import { fileCollectionPersistOptions, keepUnsavedAtLaunch } from './lib/fileCollectionPersistence';
import { createFolderSyncActions } from './lib/folderSyncActions';
import { whenSettingsHydrated } from './lib/whenSettingsHydrated';
import { useCollectionStore } from './useCollectionStore';
import { useWorkflowStore } from './useWorkflowStore';

// Runtime UI sync state (distinct from the persisted file `SyncState` in
// shared/collections/legacy-file-schema.ts, which tracks git file states like 'new'/'deleted').
export type FileSyncUiState = 'synced' | 'modified' | 'conflict' | 'loading' | 'error';

// Conflict information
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
  /** 'git': an in-app git operation already changed the files on disk. */
  origin?: 'external' | 'git';
}

export { FOLDER_SYNC_CONFLICT_ID } from './lib/folderSyncActions';

// File collection metadata
export interface FileCollectionInfo {
  collectionId: string;
  directoryPath: string;
  syncState: FileSyncUiState;
  lastSynced: number;
  isWatching: boolean;
  error?: string;
  /** In-memory edits not on disk that `syncState` can't show (an `error` after a failed save or edit). */
  hasUnsavedChanges?: boolean;
  /** Main could not turn folder sync on; only a successful enable clears it. */
  folderSyncError?: string;
}

interface FileCollectionState {
  // Map of collection ID to file info
  fileCollections: Record<string, FileCollectionInfo>;

  // Active conflicts that need resolution
  conflicts: ConflictState[];

  // Default directory for new file collections
  defaultDirectory: string | null;

  // Actions
  registerFileCollection: (collectionId: string, directoryPath: string) => void;
  unregisterFileCollection: (collectionId: string) => void;
  updateSyncState: (collectionId: string, state: FileSyncUiState, error?: string) => void;
  markAsSynced: (collectionId: string) => void;
  setWatching: (collectionId: string, isWatching: boolean) => void;
  markUnsavedChanges: (collectionId: string) => void;
  setFolderSyncError: (collectionId: string, error: string | undefined) => void;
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

      unregisterFileCollection: (collectionId) =>
        set((state) => {
          const { [collectionId]: _, ...rest } = state.fileCollections;
          return {
            fileCollections: rest,
            conflicts: state.conflicts.filter((c) => c.collectionId !== collectionId),
          };
        }),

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
              },
            },
          };
        }),

      markAsSynced: (collectionId) =>
        set((state) => {
          const existing = state.fileCollections[collectionId];
          if (!existing) return state;
          return {
            fileCollections: {
              ...state.fileCollections,
              [collectionId]: {
                ...existing,
                // Saved, but folder sync is still off in main: keep saying so.
                syncState: existing.folderSyncError ? 'error' : 'synced',
                lastSynced: Date.now(),
                error: existing.folderSyncError,
                hasUnsavedChanges: undefined,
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

function getElectronOwsWorkspace(): ElectronAPI['owsWorkspace'] | null {
  if (typeof window !== 'undefined' && window.electron?.owsWorkspace) {
    return window.electron.owsWorkspace;
  }
  return null;
}

async function loadOwsWorkspaceForCollection(
  directoryPath: string,
  collectionId: string
): Promise<void> {
  const workspace = getElectronOwsWorkspace();
  if (!workspace) return;
  const listed = await workspace.list(directoryPath);
  if (!listed.ok) throw new Error(listed.error);
  const loaded = await Promise.all(
    listed.workflowIds.map(async (workspaceId) => {
      const result = await workspace.load(directoryPath, workspaceId);
      if (!result.ok) throw new Error(result.error);
      return { workspaceId, artifact: result.artifact };
    })
  );

  workflowReloadCollections.add(collectionId);
  try {
    const workflowStore = useWorkflowStore.getState();
    const existing = new Map(
      workflowStore.workflows
        .filter((workflow) => workflow.collectionId === collectionId)
        .map((workflow) => [workflow.workspaceId ?? workflow.id, workflow])
    );
    workflowStore.removeWorkflowsByCollectionId(collectionId);
    const now = Date.now();
    for (const { workspaceId, artifact } of loaded) {
      const previous = existing.get(workspaceId);
      workflowStore.addWorkflow({
        id: previous?.id ?? uuidv4(),
        collectionId,
        workspaceId,
        document: artifact.workflow,
        bindings: artifact.bindings,
        layout: artifact.layout,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      });
    }
  } finally {
    workflowReloadCollections.delete(collectionId);
  }
}

async function saveOwsWorkspaceForCollection(
  directoryPath: string,
  collectionId: string
): Promise<void> {
  const workspace = getElectronOwsWorkspace();
  if (!workspace) return;
  const workflowStore = useWorkflowStore.getState();
  const workflows = workflowStore.workflows.filter(
    (workflow) => workflow.collectionId === collectionId
  );
  const desired = new Set<string>();
  for (const workflow of workflows) {
    const workspaceId = workflow.workspaceId ?? workflow.id;
    desired.add(workspaceId);
    const result = await workspace.save(directoryPath, workspaceId, {
      workflow: workflow.document,
      bindings: workflow.bindings,
      layout: workflow.layout,
    });
    if (!result.ok) throw new Error(result.error);
  }
  const listed = await workspace.list(directoryPath);
  if (!listed.ok) throw new Error(listed.error);
  for (const workspaceId of listed.workflowIds) {
    if (desired.has(workspaceId)) continue;
    const result = await workspace.delete(directoryPath, workspaceId);
    if (!result.ok) throw new Error(result.error);
  }
}

export { reconcileCollectionIds } from './lib/reconcileCollectionIds';
export { isElectron as isElectronEnvironment };

import { reconcileCollectionIds } from './lib/reconcileCollectionIds';

/**
 * Register a main-process file watcher for a collection directory and reflect
 * the result in the store. The active-watcher set IS the git allowlist (see
 * `restoreFileCollectionWatchers`), so `isWatching` tracks whether the watch
 * actually took. Rejects only if the IPC invoke itself fails.
 */
async function startWatching(collectionId: string, directoryPath: string): Promise<void> {
  const electron = getElectronCollections();
  if (!electron) return;
  const res = await electron.watchDirectory(directoryPath);
  useFileCollectionStore.getState().setWatching(collectionId, res?.success !== false);
  if (res?.success === false) return;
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

    // Upsert into the collection store. This is also the reload primitive
    // (ConflictDialog "Load external", post-checkout reload), so it MUST replace
    // an existing collection rather than append — `addCollection` appends, which
    // would duplicate the collection in the sidebar on every reload.
    const collectionStore = useCollectionStore.getState();
    const openCollection = collectionStore.getCollectionById(collection.id);
    if (openCollection) {
      reconcileCollectionIds(openCollection, collection);
      collectionStore.updateCollection(collection.id, diskReloadUpdates(collection));
    } else {
      collectionStore.addCollection(collection);
    }

    fileStore.registerFileCollection(collection.id, directoryPath);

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

  return result as { success: boolean; error?: string };
}

type SaveToDirectoryResult = Awaited<ReturnType<ElectronAPI['collections']['saveToDirectory']>>;

function itemNameList(names: readonly string[]): string {
  const shown = names.slice(0, 3).map((n) => (n === '<collection>' ? 'the collection' : n));
  const hidden = names.length - shown.length;
  return hidden > 0 ? `${shown.join(', ')} and ${hidden} more` : shown.join(', ');
}

/** The file on disk differs from the app after this save: say where, naming items only. */
function notifySaveRedactions(
  collectionId: string,
  redactions: SaveToDirectoryResult['redactions']
): void {
  if (!redactions) return;
  const { credentialsRemovedFrom, addressesBlankedIn } = redactions;
  const parts: string[] = [];
  if (addressesBlankedIn.length > 0) {
    parts.push(
      `A broker / registry address may hold credentials and was saved blank in ${itemNameList(addressesBlankedIn)}. Re-enter it after reloading, and use the password fields for credentials.`
    );
  }
  if (credentialsRemovedFrom.length > 0) {
    parts.push(`Credentials were not written to disk for ${itemNameList(credentialsRemovedFrom)}.`);
  }
  if (parts.length === 0) return;
  // One toast per collection: a repeat save replaces it rather than stacking.
  toast.warning(parts.join(' '), { id: `collection-save-redactions:${collectionId}` });
}

export async function saveCollectionToDirectory(
  collection: Collection,
  directoryPath: string
): Promise<SaveToDirectoryResult> {
  const electron = getElectronCollections();
  if (!electron) {
    return { success: false, error: 'File collections only available in Electron' };
  }

  const fileStore = useFileCollectionStore.getState();
  fileStore.updateSyncState(collection.id, 'loading');

  const result = await electron.saveToDirectory(collection, directoryPath);
  if (result.success) {
    fileStore.markAsSynced(collection.id);
    notifySaveRedactions(collection.id, result.redactions);
  } else {
    fileStore.updateSyncState(collection.id, 'error', result.error);
    fileStore.markUnsavedChanges(collection.id); // the edits are still only in memory
  }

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
  const result = await syncFileCollection(conflict.collectionId);
  if (result.success) store.removeConflict(conflict.collectionId, conflict.itemId);
  return result.success ? { success: true } : { success: false, error: result.error };
}

// Sync a file collection (save current state to disk)
export async function syncFileCollection(collectionId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  const fileStore = useFileCollectionStore.getState();
  const fileInfo = fileStore.getFileInfo(collectionId);
  if (!fileInfo) {
    return { success: false, error: 'Not a file collection' };
  }

  const collectionStore = useCollectionStore.getState();
  const collection = collectionStore.getCollectionById(collectionId);
  if (!collection) {
    return { success: false, error: 'Collection not found' };
  }

  const result = await saveCollectionToDirectory(collection, fileInfo.directoryPath);
  if (!result.success) return result;
  try {
    await saveOwsWorkspaceForCollection(fileInfo.directoryPath, collectionId);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fileStore.updateSyncState(collectionId, 'error', message);
    fileStore.markUnsavedChanges(collectionId);
    return { success: false, error: message };
  }
}

// Open collection directory in file explorer
export async function openCollectionInExplorer(collectionId: string): Promise<void> {
  const electron = getElectronCollections();
  const fileStore = useFileCollectionStore.getState();
  const fileInfo = fileStore.getFileInfo(collectionId);

  if (electron && fileInfo) {
    await electron.openInExplorer(fileInfo.directoryPath);
  }
}

// Select a directory for a new file collection
export async function selectCollectionDirectory(): Promise<string | null> {
  const electron = getElectronCollections();
  if (!electron) return null;

  const result = await electron.selectDirectory();
  if (!result.canceled && result.filePaths?.[0]) {
    return result.filePaths[0];
  }
  return null;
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
): Promise<{ success: boolean; error?: string }> {
  const collectionStore = useCollectionStore.getState();
  const collection = collectionStore.getCollectionById(collectionId);
  if (!collection) {
    return { success: false, error: 'Collection not found' };
  }
  const { hasBucketBinding } = await import('@/features/sync/persistedBindings');
  if (await hasBucketBinding(collectionId)) throw new SyncChannelInUseError('s3');

  const result = await saveCollectionToDirectory(collection, directoryPath);
  if (result.success) {
    useFileCollectionStore.getState().registerFileCollection(collectionId, directoryPath);

    // Start watching (the active-watcher set is the git allowlist).
    await startWatching(collectionId, directoryPath);
    try {
      await saveOwsWorkspaceForCollection(directoryPath, collectionId);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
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
  const { fileCollections, setWatching } = useFileCollectionStore.getState();
  // A collection that failed to reload must not claim "synced"; a conflict says more, keep it.
  const markFailed = (collectionId: string, message: string) => {
    setWatching(collectionId, false);
    const store = useFileCollectionStore.getState();
    if (store.fileCollections[collectionId]?.syncState === 'conflict') return;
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
const workflowReloadCollections = new Set<string>();

function workflowArtifactsChanged(
  current: ReturnType<typeof useWorkflowStore.getState>['workflows'],
  previous: ReturnType<typeof useWorkflowStore.getState>['workflows'],
  collectionId: string
): boolean {
  const currentForCollection = current.filter((workflow) => workflow.collectionId === collectionId);
  const previousForCollection = previous.filter(
    (workflow) => workflow.collectionId === collectionId
  );
  return (
    currentForCollection.length !== previousForCollection.length ||
    currentForCollection.some((workflow, index) => {
      const before = previousForCollection[index];
      return (
        !before ||
        before.id !== workflow.id ||
        before.workspaceId !== workflow.workspaceId ||
        before.updatedAt !== workflow.updatedAt
      );
    })
  );
}

/** A local edit: `synced` → `modified`; in `error` the badge stays but the edit is recorded. */
function markLocalEdit(info: FileCollectionInfo): void {
  const fileStore = useFileCollectionStore.getState();
  if (info.syncState === 'synced') fileStore.updateSyncState(info.collectionId, 'modified');
  else if (info.syncState === 'error') fileStore.markUnsavedChanges(info.collectionId);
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
      if (current !== before && before) markLocalEdit(info);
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

    if (!fileInfo) return;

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
          if (!result.success) {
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
