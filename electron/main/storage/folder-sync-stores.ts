/** Where folder sync keeps its snapshots: userData, never the synced folder, so they do not sync. */
import * as path from 'node:path';
import { app } from 'electron';
import { parseSyncDocument } from './folder-sync';
import { createSyncBaseStore, type SyncBaseStore } from './sync-base-store';

let baseStore: SyncBaseStore | null = null;
let savedStore: SyncBaseStore | null = null;

const createStore = (folder: string) =>
  createSyncBaseStore({
    rootDir: path.join(app.getPath('userData'), folder),
    parse: parseSyncDocument,
  });

/** The version last loaded from disk: the common ancestor of a merge. */
export function getBaseStore(): SyncBaseStore {
  baseStore ??= createStore('sync-base');
  return baseStore;
}

/** What the app wrote itself since: after a crash its own save is no external change. */
export function getSavedStore(): SyncBaseStore {
  savedStore ??= createStore('sync-saved');
  return savedStore;
}

export function closeSnapshotStores(): void {
  baseStore = null;
  savedStore = null;
}
