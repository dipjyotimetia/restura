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
  owsWorkspace: {
    list: 'ows-workspace:list',
    load: 'ows-workspace:load',
    save: 'ows-workspace:save',
    delete: 'ows-workspace:delete',
  },
} as const;

export const STORAGE_EVENT = {
  collectionFileChanged: 'collection:file-changed',
  collectionSyncConflicts: 'collection:sync-conflicts',
} as const;
