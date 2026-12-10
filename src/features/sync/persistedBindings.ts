/**
 * Authoritative bucket-binding reads (ADR 0047): main's binding list on
 * desktop, the sync Dexie bindings table on web. Unlike `useSyncStore`, these
 * hold while sync is off or before the sync store hydrates, so checks that
 * guard invariant 5 (one channel per collection) or clean up a deleted
 * collection's binding use them. Kept light: no S3 stack is loaded here.
 */
import { getElectronAPI } from '@/lib/shared/platform';
import { useSyncStore } from '@/store/useSyncStore';
import { loadBindingInfos } from './syncBaseDb';

/** The ids that have a stored binding. Throws when the store cannot be read. */
export async function readPersistedBindingIds(): Promise<Set<string>> {
  const electron = getElectronAPI();
  if (electron?.s3Sync) {
    // List stays allowed while main's sync gate is closed.
    const res = await electron.s3Sync.list();
    if (!res.ok) throw new Error(res.error);
    return new Set(res.result.map((b) => b.collectionId));
  }
  return new Set((await loadBindingInfos()).map((b) => b.collectionId));
}

/** True when the collection is bound to a bucket (in memory or persisted). */
export async function hasBucketBinding(collectionId: string): Promise<boolean> {
  if (useSyncStore.getState().bindings[collectionId]) return true;
  return (await readPersistedBindingIds()).has(collectionId);
}
