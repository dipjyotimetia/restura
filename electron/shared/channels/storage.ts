// IPC channels: Persistence: electron-store, filesystem collections, OWS workspaces.
// Composed into IPC / EVENT / EVENT_PREFIX by ../channels.ts.

export const STORAGE_IPC = {
  store: {
    get: 'store:get',
    set: 'store:set',
    delete: 'store:delete',
    clear: 'store:clear',
    has: 'store:has',
  },
  // The renderer's database and the encrypted store files: damage and copies.
  savedData: {
    report: 'saved-data:report',
    dismiss: 'saved-data:dismiss',
    restart: 'saved-data:restart',
    deleteCopies: 'saved-data:delete-copies',
    resetFiles: 'saved-data:reset-files',
  },
  collection: {
    loadDirectory: 'collection:load-directory',
    saveDirectory: 'collection:save-directory',
    watch: 'collection:watch',
    unwatch: 'collection:unwatch',
    selectDirectory: 'collection:select-directory',
    openInExplorer: 'collection:open-in-explorer',
    getFileInfo: 'collection:get-file-info',
    saveBrunoDirectory: 'collection:save-bruno-directory',
    inspectExportTarget: 'collection:inspect-export-target',
    // Folder sync (ADR 0047, phase 1)
    setFolderSync: 'collection:set-folder-sync',
    mergeExternal: 'collection:merge-external',
    ackMergeExternal: 'collection:ack-merge-external',
    resolveSyncConflict: 'collection:resolve-sync-conflict',
  },
  // Collection sync gate (ADR 0047): the renderer pushes { optIn, flag } to main.
  collectionSync: {
    setGate: 'collection-sync:set-gate',
  },
  // Bring-your-own bucket sync (ADR 0047, phase 4).
  s3Sync: {
    bind: 's3-sync:bind',
    list: 's3-sync:list',
    sync: 's3-sync:sync',
    unbind: 's3-sync:unbind',
    commit: 's3-sync:commit',
    cancel: 's3-sync:cancel',
  },
  owsWorkspace: {
    list: 'ows-workspace:list',
    load: 'ows-workspace:load',
    save: 'ows-workspace:save',
    delete: 'ows-workspace:delete',
  },
} as const;

export const STORAGE_EVENT = {
  savedDataFileReset: 'saved-data:file-reset',
  collectionFileChanged: 'collection:file-changed',
  collectionSyncConflicts: 'collection:sync-conflicts',
} as const;
