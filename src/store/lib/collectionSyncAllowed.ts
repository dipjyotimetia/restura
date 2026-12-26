/**
 * The one renderer predicate for collection sync and sharing (ADR 0047): the
 * user's opt-in (settings.collectionSync.enabled, default off) AND the
 * `collections.sync` kill switch. Share links, bucket sync and folder sync all
 * read it from here. Electron main, the Worker and self-host enforce their own
 * side as well.
 */
import { COLLECTION_SYNC_FLAG, getFlag, subscribeFlags, useFlag } from '@/lib/shared/feature-flags';
import { useSettingsStore } from '../useSettingsStore';

type Settings = ReturnType<typeof useSettingsStore.getState>['settings'];

/** The opt-in alone (main's gate needs it separately from the kill switch). */
export function isCollectionSyncOptedIn(
  settings: Settings = useSettingsStore.getState().settings
): boolean {
  return settings.collectionSync?.enabled === true;
}

/** Opt-in AND kill switch, read now. */
export function isCollectionSyncAllowed(): boolean {
  return isCollectionSyncOptedIn() && getFlag(COLLECTION_SYNC_FLAG);
}

/** Opt-in AND kill switch, for components. */
export function useCollectionSyncAllowed(): boolean {
  const optedIn = useSettingsStore((s) => isCollectionSyncOptedIn(s.settings));
  const flag = useFlag(COLLECTION_SYNC_FLAG);
  return optedIn && flag;
}

/** Calls `listener` whenever the combined value changes; returns unsubscribe. */
export function subscribeCollectionSyncAllowed(listener: (allowed: boolean) => void): () => void {
  let previous = isCollectionSyncAllowed();
  const check = () => {
    const now = isCollectionSyncAllowed();
    if (now === previous) return;
    previous = now;
    listener(now);
  };
  const unsubscribeSettings = useSettingsStore.subscribe(check);
  const unsubscribeFlags = subscribeFlags(check);
  return () => {
    unsubscribeSettings();
    unsubscribeFlags();
  };
}
