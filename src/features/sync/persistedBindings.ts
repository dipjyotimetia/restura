/**
 * Authoritative bucket-binding reads (ADR 0047): main's binding list on
 * desktop, the sync Dexie bindings table on web. Unlike `useSyncStore`, these
 * hold while sync is off or before the sync store hydrates, so checks that
 * guard invariant 5 (one channel per collection) or clean up a deleted
 * collection's binding use them. Kept light: no S3 stack is loaded here.
 */
import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import { getElectronAPI } from '@/lib/shared/platform';
import { useSyncStore } from '@/store/useSyncStore';
import { loadBindingInfos } from './syncBaseDb';

/** The stored bindings. Throws when the store cannot be read. */
export async function readPersistedBindingInfos(): Promise<S3SyncBindingInfo[]> {
  const electron = getElectronAPI();
  if (electron?.s3Sync) {
    // List stays allowed while main's sync gate is closed.
    const res = await electron.s3Sync.list();
    if (!res.ok) throw new Error(res.error);
    return res.result;
  }
  return loadBindingInfos();
}

/** The ids that have a stored binding. Throws when the store cannot be read. */
export async function readPersistedBindingIds(): Promise<Set<string>> {
  return new Set((await readPersistedBindingInfos()).map((b) => b.collectionId));
}

/** True when the collection is bound to a bucket (in memory or persisted). */
export async function hasBucketBinding(collectionId: string): Promise<boolean> {
  if (useSyncStore.getState().bindings[collectionId]) return true;
  return (await readPersistedBindingIds()).has(collectionId);
}
