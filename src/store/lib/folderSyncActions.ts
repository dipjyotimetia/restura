import type { GitConflictResolution, GitMergeConflictDetail } from '@shared/git-types';
import { toast } from 'sonner';
import type { Collection } from '@/types';
import type { ElectronAPI } from '../../../electron/types/electron-api';
import { isCleanFileCollection } from '../fileReloadGuard';
import { useCollectionStore } from '../useCollectionStore';
import type { ConflictState, FileCollectionInfo, FileSyncUiState } from '../useFileCollectionStore';
import { adoptReloadedCollection } from './adoptReloadedCollection';
import { isCollectionSyncAllowed } from './collectionSyncAllowed';
import { whenCollectionSyncGateReady } from './collectionSyncGate';
import type { FolderStatus } from './folderStatus';
import { isGitOpActive } from './gitOpMarker';
import { hasLocalOnlySecrets, holdsSecrets } from './localOnlySecrets';

/**
 * How an external change met unsaved local edits: adopted ('merged'), needs the
 * keep-local / load-external choice ('manual'), or needs it because the
 * renderer holds secret values that exist only in memory ('local-secrets').
 */
export type DirtyMergeOutcome = 'merged' | 'manual' | 'local-secrets';

/** What changed the files on disk: a sync client or editor, or an in-app git operation. */
export type DiskChangeOrigin = 'external' | 'git';

/**
 * The dialog text for a collection holding secret values that exist only in
 * memory. Honest about what each choice does: only folder sync archives what
 * Keep local overwrites, and after git the disk already has the new version.
 */
export function localSecretsMessage(origin: DiskChangeOrigin, folderSync: boolean): string {
  const held = 'This collection holds secret values that exist only in this window, so ';
  const vault = 'Move them to the vault (a secret handle) to avoid this.';
  if (origin === 'git') {
    // Keep local never re-saves after git: that would push a revert of what was pulled.
    return (
      `${held}it was not reloaded. Git already changed the files on disk. Keep local keeps ` +
      'your unsaved version in the app: saving it overwrites what git just brought in, and ' +
      "your next Sync commits that as a revert. Load git's version loses the in-memory " +
      'secrets; move them to the vault to keep them.'
    );
  }
  if (folderSync) {
    return (
      `${held}the external change cannot be merged automatically. Keep local saves your ` +
      'version and archives the external change; Load external loses the unsaved secrets. ' +
      'Move them to the vault (a secret handle) so future changes merge.'
    );
  }
  return (
    `${held}it was not reloaded. Keep local overwrites the external change; Load external ` +
    `loses the unsaved secrets. ${vault}`
  );
}

const DIRTY_CONFLICT_MESSAGE =
  'Files changed externally while this collection has unsaved local changes';
/** Also what an unanswered question about edits from before a restart becomes. */
const UNSAVED_AND_CHANGED_MESSAGE =
  'This collection has changes that are not saved to its folder, and the files there changed ' +
  'too. Keep local saves your version over them; Load external replaces it with the files on disk.';
const GIT_DIRTY_CONFLICT_MESSAGE =
  'Git changed the files on disk while this collection has unsaved local changes. Keep local ' +
  'keeps your unsaved version in the app: saving it overwrites what git brought in, and your ' +
  "next Sync commits that as a revert. Load git's version discards the unsaved changes.";

/** One toast for every collection whose folder sync could not be turned on. */
const ENABLE_FAILED_TOAST_ID = 'folder-sync-enable-failed';

/** `itemId` of the folder-sync conflict entry (one per collection). */
export const FOLDER_SYNC_CONFLICT_ID = 'folder-sync';

interface FileStoreView {
  fileCollections: Record<string, FileCollectionInfo>;
  conflicts: ConflictState[];
  addConflict: (conflict: ConflictState) => void;
  removeConflict: (collectionId: string, itemId?: string) => void;
  updateSyncState: (collectionId: string, state: FileSyncUiState, error?: string) => void;
  markUnsavedChanges: (collectionId: string) => void;
  setFolderSyncError: (collectionId: string, error: string | undefined) => void;
  setFolderStatus: (collectionId: string, status: FolderStatus) => void;
}

interface FolderSyncDeps {
  getElectron: () => ElectronAPI['collections'] | null;
  getFileStore: () => FileStoreView;
  reload: (
    directoryPath: string
  ) => Promise<{ success: boolean; collection?: Collection; error?: string }>;
}

/** Renderer side of folder sync (ADR 0047, phase 1). */
export function createFolderSyncActions(deps: FolderSyncDeps) {
  /**
   * Folder sync (ADR 0047, phase 1) is on only when the user opted in
   * (settings.collectionSync.enabled, default off) AND the collections.sync kill
   * switch allows it. Off means file collections behave exactly as before.
   */
  function isFolderSyncActive(): boolean {
    return deps.getElectron() !== null && isCollectionSyncAllowed();
  }

  /** Push the current folder-sync gate to every watched file collection. */
  async function applyFolderSyncSetting(): Promise<void> {
    const electron = deps.getElectron();
    // Web and self-host: no main process, no folder sync. Nothing to apply.
    if (!electron?.setFolderSync) return;
    // Main refuses an enable until it has the current gate (ADR 0047).
    await whenCollectionSyncGateReady();
    const active = isFolderSyncActive();
    const fileStore = deps.getFileStore();
    const failures: string[] = [];
    for (const info of Object.values(fileStore.fileCollections)) {
      if (!info.isWatching) continue;
      const result = await electron.setFolderSync(
        info.directoryPath,
        active,
        isCleanFileCollection(info)
      );
      if (active && result && !result.success) {
        failures.push(reportEnableFailure(info, result.error, false));
      } else {
        // On, or off by choice: either way main is not failing to enable it.
        clearEnableFailure(info.collectionId);
      }
      if (!active && clearFolderSyncConflict(info.collectionId)) await catchUp(info.collectionId);
    }
    announceEnableFailures(failures);
  }

  /**
   * Main could not turn folder sync on: say so, never look on while it is off.
   * Unsaved edits stay marked (an 'error' badge alone counts as clean) and an
   * open conflict keeps its state. The flag survives saves until an enable works.
   */
  function reportEnableFailure(info: FileCollectionInfo, error?: string, announce = true): string {
    const reason = `Folder sync is off for this collection: ${error ?? 'unknown error'}`;
    const store = deps.getFileStore();
    const current = store.fileCollections[info.collectionId] ?? info;
    store.setFolderSyncError(info.collectionId, reason);
    if (current.syncState !== 'conflict') {
      if (!isCleanFileCollection(current)) store.markUnsavedChanges(info.collectionId);
      store.updateSyncState(info.collectionId, 'error', reason);
    }
    if (announce) announceEnableFailures([reason]);
    return reason;
  }

  function announceEnableFailures(reasons: string[]): void {
    if (reasons.length === 0) return;
    const message =
      reasons.length === 1
        ? (reasons[0] as string)
        : `Folder sync is off for ${reasons.length} collections. Check each collection's status for the reason.`;
    toast.error(message, { id: ENABLE_FAILED_TOAST_ID });
  }

  function clearEnableFailure(collectionId: string): void {
    const store = deps.getFileStore();
    const info = store.fileCollections[collectionId];
    if (!info?.folderSyncError) return;
    store.setFolderSyncError(collectionId, undefined);
    if (info.syncState === 'error' && info.error === info.folderSyncError) {
      store.updateSyncState(collectionId, info.hasUnsavedChanges ? 'modified' : 'synced');
    }
  }

  /** False when there was none. */
  function clearFolderSyncConflict(collectionId: string): boolean {
    const fileStore = deps.getFileStore();
    if (!fileStore.conflicts.some((c) => c.collectionId === collectionId && c.syncConflicts))
      return false;
    fileStore.removeConflict(collectionId, FOLDER_SYNC_CONFLICT_ID);
    if (!fileStore.conflicts.some((c) => c.collectionId === collectionId && !c.syncConflicts)) {
      const info = deps.getFileStore().fileCollections[collectionId];
      if (info?.syncState === 'conflict') {
        fileStore.updateSyncState(collectionId, info.hasUnsavedChanges ? 'modified' : 'synced');
      }
    }
    return true;
  }

  /** Changes on disk were not loaded while a copy waited for an answer. */
  async function catchUp(collectionId: string): Promise<void> {
    const info = deps.getFileStore().fileCollections[collectionId];
    if (info && isCleanFileCollection(info)) await reloadUnlessLocalSecrets(info);
  }

  /** Collections whose conflict is being resolved here: that reloads the folder itself. */
  const resolving = new Set<string>();

  function showFolderSyncConflicts(info: FileCollectionInfo, conflicts: GitMergeConflictDetail[]) {
    const fileStore = deps.getFileStore();
    if (conflicts.length === 0) {
      // The copy is gone: resolved by someone else who shares the folder.
      if (clearFolderSyncConflict(info.collectionId) && !resolving.has(info.collectionId)) {
        void catchUp(info.collectionId).catch(() => undefined);
      }
      return;
    }
    // The conflict state replaces `modified`: keep that there are unsaved edits.
    const current = fileStore.fileCollections[info.collectionId] ?? info;
    if (current.syncState !== 'conflict' && !isCleanFileCollection(current)) {
      fileStore.markUnsavedChanges(info.collectionId);
    }
    fileStore.addConflict({
      collectionId: info.collectionId,
      itemId: FOLDER_SYNC_CONFLICT_ID,
      itemName:
        conflicts.length === 1 ? (conflicts[0]?.path ?? 'file') : `${conflicts.length} files`,
      filePath: info.directoryPath,
      localModified: info.lastSynced,
      externalModified: Date.now(),
      message:
        'Your cloud drive kept two versions of the same file. Changes that do not overlap were merged; pick a version for each conflict below.',
      syncConflicts: conflicts,
    });
    fileStore.updateSyncState(info.collectionId, 'conflict');
  }

  /**
   * Resolve one folder-sync conflict. Once none remain the collection reloads
   * from disk, which now holds the merged result.
   */
  async function resolveFolderSyncConflict(
    collectionId: string,
    resolution: GitConflictResolution | { conflictId: string; kind: 'keep-both' }
  ): Promise<string | null> {
    const electron = deps.getElectron();
    const info = deps.getFileStore().fileCollections[collectionId];
    if (!electron?.resolveSyncConflict || !info) return 'Folder sync is not available';
    resolving.add(collectionId);
    const result = await electron
      .resolveSyncConflict(info.directoryPath, resolution)
      .finally(() => resolving.delete(collectionId));
    if (!result.success) return result.error ?? 'Resolve failed';
    const entry = deps
      .getFileStore()
      .conflicts.find((c) => c.collectionId === collectionId && c.syncConflicts);
    const remaining = (entry?.syncConflicts ?? []).filter((c) => c.id !== resolution.conflictId);
    if (remaining.length > 0 && result.remaining !== 0) {
      showFolderSyncConflicts(info, remaining);
      return null;
    }
    clearFolderSyncConflict(collectionId);
    // Unsaved edits must survive: merge in memory instead of reloading over them.
    const current = deps.getFileStore().fileCollections[collectionId] ?? info;
    if (!isCleanFileCollection(current)) {
      // Not adopted: the ordinary keep-local / load-external conflict, so the
      // next save cannot silently overwrite the resolved file.
      const outcome = await mergeExternalIntoDirty(current);
      if (outcome !== 'merged') raiseDirtyConflict(current, outcome === 'local-secrets');
      return null;
    }
    const reload = await reloadUnlessLocalSecrets(info);
    return reload.success ? null : (reload.error ?? 'Reload failed');
  }

  /** Raise the keep-local / load-external choice for an external change. */
  function raiseDirtyConflict(
    info: FileCollectionInfo,
    knownSecrets: boolean,
    filePath: string = info.directoryPath,
    externalModified: number = Date.now(),
    origin: DiskChangeOrigin = 'external'
  ): void {
    const fileStore = deps.getFileStore();
    // Recomputed so a later event never replaces the warning with a generic one.
    const collection = useCollectionStore.getState().getCollectionById(info.collectionId);
    const unsavedSecrets = knownSecrets || (!!collection && hasLocalOnlySecrets(collection));
    // Watcher events during or after a git operation are git's, and must not
    // downgrade an open git conflict's wording.
    const gitOpen = fileStore.conflicts.some(
      (c) => c.collectionId === info.collectionId && !c.syncConflicts && c.origin === 'git'
    );
    const wasUnsavedOnly = fileStore.conflicts.some(
      (c) => c.collectionId === info.collectionId && c.unsavedOnly
    );
    const effective: DiskChangeOrigin =
      gitOpen || isGitOpActive(info.directoryPath) ? 'git' : origin;
    fileStore.addConflict({
      collectionId: info.collectionId,
      itemName: filePath.split(/[\\/]/).pop() || 'Unknown',
      filePath,
      localModified: info.lastSynced,
      externalModified,
      message: unsavedSecrets
        ? localSecretsMessage(effective, isFolderSyncActive())
        : effective === 'git'
          ? GIT_DIRTY_CONFLICT_MESSAGE
          : wasUnsavedOnly
            ? UNSAVED_AND_CHANGED_MESSAGE
            : DIRTY_CONFLICT_MESSAGE,
      ...(effective === 'git' ? { origin: effective } : {}),
      ...(unsavedSecrets ? { unsavedSecrets } : {}),
    });
    fileStore.updateSyncState(info.collectionId, 'conflict');
  }

  /**
   * A clean in-place reload would drop secret values that exist only in memory:
   * for every file collection (folder sync on or off), ask instead (keep local
   * / load external). `origin` words the dialog for what changed the disk.
   */
  async function reloadUnlessLocalSecrets(
    info: FileCollectionInfo,
    filePath?: string,
    origin: DiskChangeOrigin = 'external'
  ): Promise<{ success: boolean; error?: string }> {
    const collection = useCollectionStore.getState().getCollectionById(info.collectionId);
    if (collection && hasLocalOnlySecrets(collection)) {
      const effective = isGitOpActive(info.directoryPath) ? 'git' : origin;
      raiseDirtyConflict(info, true, filePath, Date.now(), effective);
      return { success: true };
    }
    return deps.reload(info.directoryPath);
  }

  /**
   * The "Open folder" action. A first open loads the folder. A folder already
   * open is never raw-reloaded over memory: a clean one goes through the
   * guarded reload (secret values that exist only in memory get the keep-local
   * / load-external choice instead of being dropped), and one with unsaved
   * edits gets that choice directly.
   */
  async function reopenDirectory(
    directoryPath: string
  ): Promise<{ success: boolean; collection?: Collection; error?: string }> {
    const info = Object.values(deps.getFileStore().fileCollections).find(
      (candidate) => candidate.directoryPath === directoryPath
    );
    const collections = useCollectionStore.getState();
    // Not open (or its collection is gone): nothing in memory to lose.
    if (!info || !collections.getCollectionById(info.collectionId)) {
      return deps.reload(directoryPath);
    }
    if (isCleanFileCollection(info)) {
      const reloaded = await reloadUnlessLocalSecrets(info);
      if (!reloaded.success) return reloaded;
    } else if (info.syncState !== 'conflict') {
      raiseDirtyConflict(info, false);
    }
    const collection = useCollectionStore.getState().getCollectionById(info.collectionId);
    return collection
      ? { success: true, collection }
      : { success: false, error: 'Failed to load collection' };
  }

  /**
   * An in-app git operation changed the files. A clean collection reloads
   * (unless it holds in-memory secrets); unsaved edits are never reloaded over:
   * with folder sync they merge in memory, otherwise git's conflict is raised.
   */
  async function applyGitChange(
    info: FileCollectionInfo
  ): Promise<{ success: boolean; error?: string }> {
    if (isCleanFileCollection(info)) return reloadUnlessLocalSecrets(info, undefined, 'git');
    const open = deps
      .getFileStore()
      .conflicts.some((c) => c.collectionId === info.collectionId && !c.syncConflicts);
    if (!open && info.syncState !== 'conflict' && isFolderSyncActive()) {
      const outcome = await mergeExternalIntoDirty(info).catch(() => 'manual' as const);
      if (outcome === 'merged') return { success: true };
    }
    noteGitChange(info);
    return { success: true };
  }

  /**
   * Git changed the files while the collection has unsaved edits: never reload
   * over them. An open conflict (raised by the watcher before git finished) is
   * re-worded for git, so Keep local cannot re-save over what git brought in;
   * otherwise the git conflict is raised now.
   */
  function noteGitChange(info: FileCollectionInfo): void {
    const open = deps
      .getFileStore()
      .conflicts.find((c) => c.collectionId === info.collectionId && !c.syncConflicts);
    raiseDirtyConflict(
      info,
      open?.unsavedSecrets === true,
      open?.filePath ?? info.directoryPath,
      open?.externalModified ?? Date.now(),
      'git'
    );
  }

  /**
   * Unsaved local edits + an external change: 3-way merge in memory. The merged
   * collection replaces the in-memory one and stays unsaved; nothing is written
   * until the user saves. Anything but 'merged' means "raise the keep-local /
   * load-disk choice". A renderer holding local-only secrets never auto-merges.
   * One merge at a time per collection: file events arrive one per file, and a
   * second merge must start from what the first one adopted.
   */
  const mergeQueues = new Map<string, Promise<DirtyMergeOutcome>>();
  function mergeExternalIntoDirty(info: FileCollectionInfo): Promise<DirtyMergeOutcome> {
    const id = info.collectionId;
    const previous = mergeQueues.get(id) ?? Promise.resolve('merged' as const);
    const next = previous.catch(() => 'manual' as const).then(() => mergeWithRetry(info));
    mergeQueues.set(id, next);
    void next
      .finally(() => {
        if (mergeQueues.get(id) === next) mergeQueues.delete(id);
      })
      .catch(() => {});
    return next;
  }

  async function mergeWithRetry(info: FileCollectionInfo): Promise<DirtyMergeOutcome> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // A conflict raised while this merge waited in the queue: the user decides.
      const current = deps.getFileStore().fileCollections[info.collectionId];
      if (current?.syncState === 'conflict') return 'manual';
      const outcome = await mergeOnce(info);
      // The renderer changed while main merged: merge again from the new state.
      if (outcome !== 'stale') return outcome;
    }
    return 'manual';
  }

  async function mergeOnce(info: FileCollectionInfo): Promise<DirtyMergeOutcome | 'stale'> {
    const electron = deps.getElectron();
    const collectionStore = useCollectionStore.getState();
    const collection = collectionStore.getCollectionById(info.collectionId);
    const current = deps.getFileStore().fileCollections[info.collectionId];
    if (!electron?.mergeExternal || !collection) return 'manual';
    const result = await electron.mergeExternal(collection, info.directoryPath, current?.itemFiles);
    if (!result.success) return 'manual';
    if (result.status === 'unchanged') return 'merged';
    // The merge is built from redacted content: adopting it would blank (or,
    // re-grafted, misdirect) a secret that exists only in memory. Fail closed.
    if (hasLocalOnlySecrets(collection)) return 'local-secrets';
    if (holdsSecrets(collection)) return 'manual';
    if (result.status === 'conflicts' || !result.collection) return 'manual';
    const merged = result.collection as Collection;
    if (useCollectionStore.getState().getCollectionById(info.collectionId) !== collection) {
      return 'stale';
    }
    merged.id = info.collectionId;
    // Main merges only a folder that it can read as a whole.
    const itemFiles = adoptReloadedCollection(collection, merged, {
      previous: current?.itemFiles ?? {},
      loaded: result.itemFiles ?? {},
      unreadable: [],
    });
    deps.getFileStore().setFolderStatus(info.collectionId, { itemFiles, unreadableFiles: [] });
    deps.getFileStore().updateSyncState(info.collectionId, 'modified');
    // Adopted: the disk versions merged are now this window's own.
    if (result.mergeId) {
      // A lost ack is harmless: the next event merges the same change again.
      await electron.ackMergeExternal?.(info.directoryPath, result.mergeId).catch(() => null);
    }
    toast.success(
      isGitOpActive(info.directoryPath)
        ? 'Merged the changes git brought in into your unsaved edits. Save to keep them.'
        : 'Merged changes from your synced folder. Save to keep them.'
    );
    return 'merged';
  }

  return {
    isFolderSyncActive,
    applyFolderSyncSetting,
    resolveFolderSyncConflict,
    showFolderSyncConflicts,
    mergeExternalIntoDirty,
    raiseDirtyConflict,
    reloadUnlessLocalSecrets,
    reopenDirectory,
    applyGitChange,
    noteGitChange,
    reportEnableFailure,
    clearEnableFailure,
  };
}
