/**
 * Web merge bases for bucket sync, in a dedicated Dexie database so the main
 * schema (src/lib/shared/database.ts) is untouched. Holds only redacted
 * OpenCollection layout text (what `prepareCollectionForSync` produced), never
 * credentials or passphrases. Also holds binding metadata on web, and the
 * blanked-secret notices on web and desktop (item ids, labels and field paths
 * only: which slots to re-enter, never their values).
 */
import type { SyncBase } from '@shared/sync/engine';
import type { BlankedSecrets } from '@shared/sync/engine-reconcile';
import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import Dexie, { type Table } from 'dexie';
import { signalDbClosed } from '@/lib/shared/persistence/storageEvents';

interface SyncBaseRow {
  collectionId: string;
  base: SyncBase;
  updatedAt: string;
}

interface BlankedNoticeRow {
  collectionId: string;
  entries: BlankedSecrets[];
}

class SyncBaseDB extends Dexie {
  bases!: Table<SyncBaseRow, string>;
  bindings!: Table<S3SyncBindingInfo, string>;
  notices!: Table<BlankedNoticeRow, string>;
  constructor() {
    super('restura-sync-bases');
    this.version(1).stores({ bases: 'collectionId', bindings: 'collectionId' });
    this.version(2).stores({
      bases: 'collectionId',
      bindings: 'collectionId',
      notices: 'collectionId',
    });
    // Another tab upgrades this schema: close (so it is not blocked) and raise
    // the app's "storage closed, reload" signal, as the main database does,
    // instead of failing later writes with a VersionError.
    this.on('versionchange', () => {
      this.close();
      signalDbClosed();
      return false;
    });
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

/** Blanked-secret notices, kept until the user dismisses them. */
export async function loadBlankedNotices(): Promise<Record<string, BlankedSecrets[]>> {
  const rows = await getDb().notices.toArray();
  return Object.fromEntries(rows.map((row) => [row.collectionId, row.entries]));
}

export async function saveBlankedNotice(
  collectionId: string,
  entries: BlankedSecrets[]
): Promise<void> {
  if (entries.length === 0) await getDb().notices.delete(collectionId);
  else await getDb().notices.put({ collectionId, entries });
}

export async function clearBlankedNotice(collectionId: string): Promise<void> {
  await getDb().notices.delete(collectionId);
}
