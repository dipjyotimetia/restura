import { COLLECTION_SYNC_FLAG, useFlag } from '@/lib/shared/feature-flags';
import { useSettingsStore } from '@/store/useSettingsStore';

/** Bucket sync is opt-in (settings) and can be vetoed by the kill-switch flag. */
export function useCollectionSyncEnabled(): boolean {
  const enabled = useSettingsStore((s) => s.settings.collectionSync?.enabled === true);
  const flag = useFlag(COLLECTION_SYNC_FLAG);
  return enabled && flag;
}
