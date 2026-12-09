import type { GitConflictResolution, GitMergeConflictDetail } from '@shared/git-types';
import { toast } from 'sonner';
import { COLLECTION_SYNC_FLAG, getFlag } from '@/lib/shared/feature-flags';
import type { Collection } from '@/types';
import type { ElectronAPI } from '../../../electron/types/electron-api';
import { isCleanFileCollection } from '../fileReloadGuard';
import { useCollectionStore } from '../useCollectionStore';
import type { ConflictState, FileCollectionInfo, FileSyncUiState } from '../useFileCollectionStore';
import { useSettingsStore } from '../useSettingsStore';
import { diskReloadUpdates } from './diskReloadUpdates';
import { hasLocalOnlySecrets } from './localOnlySecrets';
import { reconcileCollectionIds } from './reconcileCollectionIds';

/**
 * How an external change met unsaved local edits: adopted ('merged'), needs the
 * keep-local / load-external choice ('manual'), or needs it because the
 * renderer holds secret values that exist only in memory ('local-secrets').
 */
export type DirtyMergeOutcome = 'merged' | 'manual' | 'local-secrets';

export const LOCAL_SECRETS_MESSAGE =
  'This collection holds secret values that exist only in this window, so the external change ' +
  'cannot be merged automatically. Move them to the vault (a secret handle) to merge next time. ' +
  'Keep local saves your version and archives the external change; Load external loses the ' +
  'unsaved secrets.';

const DIRTY_CONFLICT_MESSAGE =
  'Files changed externally while this collection has unsaved local changes';

/** `itemId` of the folder-sync conflict entry (one per collection). */
export const FOLDER_SYNC_CONFLICT_ID = 'folder-sync';

interface FileStoreView {
  fileCollections: Record<string, FileCollectionInfo>;
  conflicts: ConflictState[];
  addConflict: (conflict: ConflictState) => void;
  removeConflict: (collectionId: string, itemId?: string) => void;
  updateSyncState: (collectionId: string, state: FileSyncUiState, error?: string) => void;
}

interface FolderSyncDeps {
  getElectron: () => ElectronAPI['collections'] | null;
  getFileStore: () => FileStoreView;
  reload: (directoryPath: string) => Promise<{ success: boolean; error?: string }>;
}

/** Renderer side of folder sync (ADR 0047, phase 1). */
export function createFolderSyncActions(deps: FolderSyncDeps) {
  /**
   * Folder sync (ADR 0047, phase 1) is on only when the user opted in
   * (settings.collectionSync.enabled, default off) AND the collections.sync kill
   * switch allows it. Off means file collections behave exactly as before.
   */
  function isFolderSyncActive(): boolean {
    return (
      deps.getElectron() !== null &&
      useSettingsStore.getState().settings.collectionSync?.enabled === true &&
      getFlag(COLLECTION_SYNC_FLAG)
    );
  }

  /** Push the current folder-sync gate to every watched file collection. */
  async function applyFolderSyncSetting(): Promise<void> {
    const electron = deps.getElectron();
    if (!electron?.setFolderSync) return;
    const active = isFolderSyncActive();
    const fileStore = deps.getFileStore();
    for (const info of Object.values(fileStore.fileCollections)) {
      if (!info.isWatching) continue;
      await electron.setFolderSync(info.directoryPath, active, isCleanFileCollection(info));
      if (!active) clearFolderSyncConflict(info.collectionId);
    }
  }

  function clearFolderSyncConflict(collectionId: string): void {
    const fileStore = deps.getFileStore();
    if (!fileStore.conflicts.some((c) => c.collectionId === collectionId && c.syncConflicts))
      return;
    fileStore.removeConflict(collectionId, FOLDER_SYNC_CONFLICT_ID);
    if (!fileStore.conflicts.some((c) => c.collectionId === collectionId && !c.syncConflicts)) {
      const info = deps.getFileStore().fileCollections[collectionId];
      if (info?.syncState === 'conflict') {
        fileStore.updateSyncState(collectionId, info.hasUnsavedChanges ? 'modified' : 'synced');
      }
    }
  }

  function showFolderSyncConflicts(info: FileCollectionInfo, conflicts: GitMergeConflictDetail[]) {
    const fileStore = deps.getFileStore();
    if (conflicts.length === 0) {
      clearFolderSyncConflict(info.collectionId);
      return;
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
    const result = await electron.resolveSyncConflict(info.directoryPath, resolution);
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
    unsavedSecrets: boolean,
    filePath: string = info.directoryPath,
    externalModified: number = Date.now()
  ): void {
    const fileStore = deps.getFileStore();
    fileStore.addConflict({
      collectionId: info.collectionId,
      itemName: filePath.split('/').pop() || 'Unknown',
      filePath,
      localModified: info.lastSynced,
      externalModified,
      message: unsavedSecrets ? LOCAL_SECRETS_MESSAGE : DIRTY_CONFLICT_MESSAGE,
      ...(unsavedSecrets ? { unsavedSecrets } : {}),
    });
    fileStore.updateSyncState(info.collectionId, 'conflict');
  }

  /**
   * A clean in-place reload would drop secret values that exist only in memory:
   * with folder sync on, ask instead (keep local / load external).
   */
  async function reloadUnlessLocalSecrets(
    info: FileCollectionInfo,
    filePath?: string
  ): Promise<{ success: boolean; error?: string }> {
    const collection = useCollectionStore.getState().getCollectionById(info.collectionId);
    if (collection && hasLocalOnlySecrets(collection)) {
      raiseDirtyConflict(info, true, filePath);
      return { success: true };
    }
    return deps.reload(info.directoryPath);
  }

  /**
   * Unsaved local edits + an external change: 3-way merge in memory. The merged
   * collection replaces the in-memory one and stays unsaved; nothing is written
   * until the user saves. Anything but 'merged' means "raise the keep-local /
   * load-disk choice". A renderer holding local-only secrets never auto-merges.
   */
  async function mergeExternalIntoDirty(info: FileCollectionInfo): Promise<DirtyMergeOutcome> {
    const electron = deps.getElectron();
    const collectionStore = useCollectionStore.getState();
    const collection = collectionStore.getCollectionById(info.collectionId);
    if (!electron?.mergeExternal || !collection) return 'manual';
    const result = await electron.mergeExternal(collection, info.directoryPath);
    if (!result.success) return 'manual';
    if (result.status === 'unchanged') return 'merged';
    // The merge is built from redacted content: adopting it would blank (or,
    // re-grafted, misdirect) a secret that exists only in memory. Fail closed.
    if (hasLocalOnlySecrets(collection)) return 'local-secrets';
    if (result.status === 'conflicts' || !result.collection) return 'manual';
    const merged = result.collection as Collection;
    const open = useCollectionStore.getState().getCollectionById(info.collectionId);
    // The renderer changed while main merged: let the user choose instead.
    if (open !== collection) return 'manual';
    merged.id = info.collectionId;
    reconcileCollectionIds(collection, merged);
    collectionStore.updateCollection(info.collectionId, diskReloadUpdates(merged));
    deps.getFileStore().updateSyncState(info.collectionId, 'modified');
    toast.success('Merged changes from your synced folder. Save to keep them.');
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
  };
}
