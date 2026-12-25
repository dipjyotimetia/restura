import type { DeepLinkPayload } from '@shared/deep-link';
import type { ChatStreamEvent } from '@shared/protocol/ai/types';
import { ipcRenderer } from 'electron';
import { EVENT, EVENT_PREFIX, eventChannel, IPC } from '../../shared/channels';
import type { ElectronAPI } from '../../types/electron-api';
import { invoke } from './invoke';

type IntegrationApi = Pick<
  ElectronAPI,
  | 'git'
  | 'mock'
  | 'capture'
  | 'mcpControl'
  | 'deepLinks'
  | 'secrets'
  | 'externalSecrets'
  | 'vault'
  | 'ai'
  | 'aiLab'
  | 'collections'
  | 'owsWorkspace'
  | 's3Sync'
>;

function subscribe<TPayload>(channel: string, callback: (payload: TPayload) => void): () => void {
  const listener = (_event: unknown, payload: TPayload) => callback(payload);
  ipcRenderer.on(channel, listener as Parameters<typeof ipcRenderer.on>[1]);
  return () =>
    ipcRenderer.removeListener(channel, listener as Parameters<typeof ipcRenderer.on>[1]);
}

export const integrationApi: IntegrationApi = {
  git: {
    init: (directoryPath) => ipcRenderer.invoke(IPC.git.init, { directoryPath }),
    status: (directoryPath) => ipcRenderer.invoke(IPC.git.status, { directoryPath }),
    log: (directoryPath, limit) =>
      ipcRenderer.invoke(IPC.git.log, {
        directoryPath,
        ...(limit !== undefined ? { limit } : {}),
      }),
    diff: (directoryPath, filePath, staged) =>
      ipcRenderer.invoke(IPC.git.diff, {
        directoryPath,
        filePath,
        ...(staged !== undefined ? { staged } : {}),
      }),
    branchList: (directoryPath) => ipcRenderer.invoke(IPC.git.branchList, { directoryPath }),
    add: (directoryPath, filePaths) =>
      ipcRenderer.invoke(IPC.git.add, { directoryPath, filePaths }),
    unstage: (directoryPath, filePaths) =>
      ipcRenderer.invoke(IPC.git.unstage, { directoryPath, filePaths }),
    discard: (directoryPath, filePaths) =>
      ipcRenderer.invoke(IPC.git.discard, { directoryPath, filePaths }),
    commit: (directoryPath, message, options) =>
      ipcRenderer.invoke(IPC.git.commit, {
        directoryPath,
        message,
        ...(options?.all !== undefined ? { all: options.all } : {}),
        ...(options?.paths !== undefined ? { paths: options.paths } : {}),
      }),
    createBranch: (directoryPath, name) =>
      ipcRenderer.invoke(IPC.git.createBranch, { directoryPath, name }),
    checkoutBranch: (directoryPath, name) =>
      ipcRenderer.invoke(IPC.git.checkoutBranch, { directoryPath, name }),
    fetch: (directoryPath) => ipcRenderer.invoke(IPC.git.fetch, { directoryPath }),
    pull: (directoryPath) => ipcRenderer.invoke(IPC.git.pull, { directoryPath }),
    push: (directoryPath) => ipcRenderer.invoke(IPC.git.push, { directoryPath }),
    clone: (parentDirectory, remoteUrl, directoryName) =>
      ipcRenderer.invoke(IPC.git.clone, { parentDirectory, remoteUrl, directoryName }),
    mergeState: (directoryPath) => ipcRenderer.invoke(IPC.git.mergeState, { directoryPath }),
    startMerge: (directoryPath, sourceRef, expectedSha) =>
      ipcRenderer.invoke(IPC.git.mergeStart, { directoryPath, sourceRef, expectedSha }),
    getMergeConflict: (directoryPath, conflictId) =>
      ipcRenderer.invoke(IPC.git.mergeConflict, { directoryPath, conflictId }),
    resolveMergeConflict: (directoryPath, resolution) =>
      ipcRenderer.invoke(IPC.git.mergeResolve, { directoryPath, resolution }),
    abortMerge: (directoryPath) => ipcRenderer.invoke(IPC.git.mergeAbort, { directoryPath }),
    completeMerge: (directoryPath, message) =>
      ipcRenderer.invoke(IPC.git.mergeComplete, { directoryPath, message }),
    sync: (directoryPath, options) =>
      ipcRenderer.invoke(IPC.git.sync, { directoryPath, ...(options ?? {}) }),
    setRemote: (directoryPath, url, name) =>
      ipcRenderer.invoke(IPC.git.setRemote, {
        directoryPath,
        url,
        ...(name !== undefined ? { name } : {}),
      }),
    cancel: (directoryPath) => ipcRenderer.invoke(IPC.git.cancel, { directoryPath }),
    worktreeFingerprint: (directoryPath) =>
      ipcRenderer.invoke(IPC.git.worktreeFingerprint, { directoryPath }),
  },
  mock: {
    start: invoke<ElectronAPI['mock']['start']>(IPC.mock.start),
    stop: invoke<ElectronAPI['mock']['stop']>(IPC.mock.stop),
    status: invoke<ElectronAPI['mock']['status']>(IPC.mock.status),
  },
  capture: {
    startBridge: invoke<ElectronAPI['capture']['startBridge']>(IPC.captureBridge.start),
    stopBridge: invoke<ElectronAPI['capture']['stopBridge']>(IPC.captureBridge.stop),
    bridgeStatus: invoke<ElectronAPI['capture']['bridgeStatus']>(IPC.captureBridge.status),
    onReceived: (callback) => subscribe(EVENT.captureReceived, callback),
  },
  mcpControl: {
    start: (options) => ipcRenderer.invoke(IPC.mcpControl.start, options),
    stop: invoke<ElectronAPI['mcpControl']['stop']>(IPC.mcpControl.stop),
    status: invoke<ElectronAPI['mcpControl']['status']>(IPC.mcpControl.status),
    sendToolResult: (payload) => ipcRenderer.invoke(IPC.mcpControl.toolResult, payload),
    onToolCall: (callback) => subscribe(EVENT.mcpControlToolCall, callback),
    onToolCancelled: (callback) => subscribe(EVENT.mcpControlToolCancelled, callback),
  },
  deepLinks: {
    subscribe: (callback) => {
      const unsubscribe = subscribe<DeepLinkPayload>(EVENT.deepLink, callback);
      void ipcRenderer.invoke(IPC.deepLink.ready);
      return unsubscribe;
    },
    acknowledge: (deliveryId) => ipcRenderer.invoke(IPC.deepLink.acknowledge, { deliveryId }),
    fetchImport: (url) => ipcRenderer.invoke(IPC.deepLink.fetchImport, { url }),
    fetchShare: (url, network, source) =>
      ipcRenderer.invoke(IPC.deepLink.fetchShare, { url, network, ...(source ? { source } : {}) }),
  },
  secrets: {
    store: invoke<ElectronAPI['secrets']['store']>(IPC.secret.store),
    storeMany: invoke<ElectronAPI['secrets']['storeMany']>(IPC.secret.storeMany),
    delete: (id) => ipcRenderer.invoke(IPC.secret.delete, { id }),
    describe: (id) => ipcRenderer.invoke(IPC.secret.describe, { id }),
    list: invoke<ElectronAPI['secrets']['list']>(IPC.secret.list),
    clear: invoke<ElectronAPI['secrets']['clear']>(IPC.secret.clear),
    copy: invoke<ElectronAPI['secrets']['copy']>(IPC.secret.copy),
  },
  externalSecrets: {
    list: invoke<ElectronAPI['externalSecrets']['list']>(IPC.externalSecrets.list),
    create: invoke<ElectronAPI['externalSecrets']['create']>(IPC.externalSecrets.create),
    update: invoke<ElectronAPI['externalSecrets']['update']>(IPC.externalSecrets.update),
    delete: (id) => ipcRenderer.invoke(IPC.externalSecrets.delete, { id }),
    clear: invoke<ElectronAPI['externalSecrets']['clear']>(IPC.externalSecrets.clear),
  },
  vault: {
    get: (key) => ipcRenderer.invoke(IPC.vault.get, { key }),
    set: (key, value) => ipcRenderer.invoke(IPC.vault.set, { key, value }),
    unset: (key) => ipcRenderer.invoke(IPC.vault.unset, { key }),
    clear: invoke<ElectronAPI['vault']['clear']>(IPC.vault.clear),
  },
  ai: {
    chat: invoke<ElectronAPI['ai']['chat']>(IPC.ai.chat),
    cancel: invoke<ElectronAPI['ai']['cancel']>(IPC.ai.chatCancel),
    onChunk: (streamId, callback) =>
      subscribe<ChatStreamEvent>(eventChannel(EVENT_PREFIX.ai.chunk, streamId), callback),
    onEnd: (streamId, callback) =>
      subscribe<{ reason: 'done' | 'cancelled' | 'error' }>(
        eventChannel(EVENT_PREFIX.ai.end, streamId),
        callback
      ),
  },
  aiLab: {
    exportTelemetry: invoke<ElectronAPI['aiLab']['exportTelemetry']>(IPC.aiLab.exportTelemetry),
    complete: invoke<ElectronAPI['aiLab']['complete']>(IPC.aiLab.complete),
    cancelComplete: invoke<ElectronAPI['aiLab']['cancelComplete']>(IPC.aiLab.completeCancel),
    stream: invoke<ElectronAPI['aiLab']['stream']>(IPC.aiLab.stream),
    cancelStream: invoke<ElectronAPI['aiLab']['cancelStream']>(IPC.aiLab.streamCancel),
    listModels: invoke<ElectronAPI['aiLab']['listModels']>(IPC.aiLab.listModels),
    testConnection: invoke<ElectronAPI['aiLab']['testConnection']>(IPC.aiLab.testConnection),
    batchSubmit: invoke<ElectronAPI['aiLab']['batchSubmit']>(IPC.aiLab.batchSubmit),
    batchStatus: invoke<ElectronAPI['aiLab']['batchStatus']>(IPC.aiLab.batchStatus),
    batchResults: invoke<ElectronAPI['aiLab']['batchResults']>(IPC.aiLab.batchResults),
    batchCancel: invoke<ElectronAPI['aiLab']['batchCancel']>(IPC.aiLab.batchCancel),
    onChunk: (streamId, callback) =>
      subscribe<ChatStreamEvent>(eventChannel(EVENT_PREFIX.aiLab.chunk, streamId), callback),
    onEnd: (streamId, callback) =>
      subscribe<{ reason: 'done' | 'cancelled' | 'error' }>(
        eventChannel(EVENT_PREFIX.aiLab.end, streamId),
        callback
      ),
  },
  collections: {
    loadFromDirectory: invoke<ElectronAPI['collections']['loadFromDirectory']>(
      IPC.collection.loadDirectory
    ),
    saveToDirectory: invoke<ElectronAPI['collections']['saveToDirectory']>(
      IPC.collection.saveDirectory
    ),
    saveBrunoToDirectory: invoke<ElectronAPI['collections']['saveBrunoToDirectory']>(
      IPC.collection.saveBrunoDirectory
    ),
    inspectExportTarget: invoke<ElectronAPI['collections']['inspectExportTarget']>(
      IPC.collection.inspectExportTarget
    ),
    watchDirectory: invoke<ElectronAPI['collections']['watchDirectory']>(IPC.collection.watch),
    unwatchDirectory: invoke<ElectronAPI['collections']['unwatchDirectory']>(
      IPC.collection.unwatch
    ),
    selectDirectory: invoke<ElectronAPI['collections']['selectDirectory']>(
      IPC.collection.selectDirectory
    ),
    openInExplorer: invoke<ElectronAPI['collections']['openInExplorer']>(
      IPC.collection.openInExplorer
    ),
    getFileInfo: invoke<ElectronAPI['collections']['getFileInfo']>(IPC.collection.getFileInfo),
    onFileChanged: (callback) => subscribe(EVENT.collectionFileChanged, callback),
    setFolderSync: invoke<ElectronAPI['collections']['setFolderSync']>(
      IPC.collection.setFolderSync
    ),
    mergeExternal: invoke<ElectronAPI['collections']['mergeExternal']>(
      IPC.collection.mergeExternal
    ),
    ackMergeExternal: invoke<ElectronAPI['collections']['ackMergeExternal']>(
      IPC.collection.ackMergeExternal
    ),
    resolveSyncConflict: invoke<ElectronAPI['collections']['resolveSyncConflict']>(
      IPC.collection.resolveSyncConflict
    ),
    onSyncConflicts: (callback) => subscribe(EVENT.collectionSyncConflicts, callback),
    setSyncGate: invoke<ElectronAPI['collections']['setSyncGate']>(IPC.collectionSync.setGate),
  },
  s3Sync: {
    bind: (input) => ipcRenderer.invoke(IPC.s3Sync.bind, input),
    list: () => ipcRenderer.invoke(IPC.s3Sync.list, {}),
    sync: (input) => ipcRenderer.invoke(IPC.s3Sync.sync, input),
    unbind: (collectionId) => ipcRenderer.invoke(IPC.s3Sync.unbind, { collectionId }),
    commit: (input) => ipcRenderer.invoke(IPC.s3Sync.commit, input),
    cancel: (collectionId) => ipcRenderer.invoke(IPC.s3Sync.cancel, { collectionId }),
  },
  owsWorkspace: {
    list: (directoryPath) => ipcRenderer.invoke(IPC.owsWorkspace.list, { directoryPath }),
    load: (directoryPath, workflowId) =>
      ipcRenderer.invoke(IPC.owsWorkspace.load, { directoryPath, workflowId }),
    save: (directoryPath, workflowId, artifact) =>
      ipcRenderer.invoke(IPC.owsWorkspace.save, { directoryPath, workflowId, ...artifact }),
    delete: (directoryPath, workflowId) =>
      ipcRenderer.invoke(IPC.owsWorkspace.delete, { directoryPath, workflowId }),
  },
};
