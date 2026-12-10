import { useCollectionStore } from '@/store/useCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';

/**
 * Entry point for the collection delete flow (kept light: the sync service and
 * its S3 stack load only when the deleted collection was actually synced).
 * Removes the binding, merge base, notice and credentials (session memory on
 * web, main-owned handles on desktop). The bucket is never touched.
 */
export async function forgetDeletedCollectionSync(collectionId: string): Promise<void> {
  // Checked when called (the delete itself, or the undo window closing): a
  // collection with this id that exists again, e.g. pulled anew under the same
  // id before the toast closed, is live and keeps its binding.
  if (useCollectionStore.getState().getCollectionById(collectionId)) return;
  const sync = useSyncStore.getState();
  if (!sync.bindings[collectionId] && !sync.blankedSecrets[collectionId]) return;
  const { forgetDeletedCollection } = await import('./s3SyncService');
  await forgetDeletedCollection(collectionId);
}
