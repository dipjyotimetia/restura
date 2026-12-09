/**
 * Web merge bases for bucket sync, in a dedicated Dexie database so the main
 * schema (src/lib/shared/database.ts) is untouched. Holds only redacted
 * OpenCollection layout text (what `prepareCollectionForSync` produced), never
 * credentials or passphrases.
 */
import type { SyncBase } from '@shared/sync/engine';
import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import Dexie, { type Table } from 'dexie';

interface SyncBaseRow {
  collectionId: string;
  base: SyncBase;
  updatedAt: string;
}

class SyncBaseDB extends Dexie {
  bases!: Table<SyncBaseRow, string>;
  bindings!: Table<S3SyncBindingInfo, string>;
  constructor() {
    super('restura-sync-bases');
    this.version(1).stores({ bases: 'collectionId', bindings: 'collectionId' });
  }
}

let db: SyncBaseDB | null = null;
function getDb(): SyncBaseDB {
  db ??= new SyncBaseDB();
  return db;
}

export async function loadSyncBase(collectionId: string): Promise<SyncBaseRow | undefined> {
  return getDb().bases.get(collectionId);
}

export async function saveSyncBase(collectionId: string, base: SyncBase): Promise<void> {
  await getDb().bases.put({ collectionId, base, updatedAt: new Date().toISOString() });
}

export async function clearSyncBase(collectionId: string): Promise<void> {
  await getDb().bases.delete(collectionId);
}

/** Web binding metadata (no secrets: the type has no secret fields). */
export async function loadBindingInfos(): Promise<S3SyncBindingInfo[]> {
  return getDb().bindings.toArray();
}

export async function saveBindingInfo(info: S3SyncBindingInfo): Promise<void> {
  await getDb().bindings.put(info);
}

export async function deleteBindingInfo(collectionId: string): Promise<void> {
  await getDb().bindings.delete(collectionId);
}
