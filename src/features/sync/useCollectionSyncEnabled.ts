import { useCollectionSyncAllowed } from '@/store/lib/collectionSyncAllowed';

/** Bucket sync is opt-in (settings) and can be vetoed by the kill-switch flag. */
export function useCollectionSyncEnabled(): boolean {
  return useCollectionSyncAllowed();
}
