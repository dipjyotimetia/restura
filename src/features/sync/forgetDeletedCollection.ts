import { useCollectionStore } from '@/store/useCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';

/**
 * Entry point for the collection delete flow (kept light: the binding reader,
 * the sync service and its S3 stack load only when needed).
 * Removes the binding, merge base, notice and credentials (session memory on
 * web, main-owned handles on desktop). The bucket is never touched.
 *
 * The in-memory sync store is empty while sync is off or not yet hydrated, so
 * the persisted bindings (main's list on desktop, the sync Dexie table on web)
 * are checked too. List and unbind stay allowed while main's sync gate is closed.
 */
export async function forgetDeletedCollectionSync(collectionId: string): Promise<void> {
  // Checked when called (the delete itself, or the undo window closing): a
  // collection with this id that exists again, e.g. pulled anew under the same
  // id before the toast closed, is live and keeps its binding.
  if (useCollectionStore.getState().getCollectionById(collectionId)) return;
  const sync = useSyncStore.getState();
  if (!sync.bindings[collectionId] && !sync.blankedSecrets[collectionId]) {
    // A failed chunk load propagates (the caller logs it); only a failed
    // read counts as "no binding".
    const { readPersistedBindingIds } = await import('./persistedBindings');
    const persisted = await readPersistedBindingIds().catch(() => new Set<string>());
    if (!persisted.has(collectionId)) return;
    // The read is async: the collection may have come back meanwhile.
    if (useCollectionStore.getState().getCollectionById(collectionId)) return;
  }
  const { forgetDeletedCollection } = await import('./s3SyncService');
  await forgetDeletedCollection(collectionId);
}
