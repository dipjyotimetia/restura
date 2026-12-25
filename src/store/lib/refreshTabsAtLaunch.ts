import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import {
  type CollectionItem,
  isConnectionPresetMode,
  isTabRequest,
  type RequestTab,
} from '@/types';
import { useCollectionStore } from '../useCollectionStore';
import { useRequestStore } from '../useRequestStore';
import { requestContentKey } from './requestContentKey';

function findItem(items: readonly CollectionItem[], id: string): CollectionItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const found = item.items && findItem(item.items, id);
    if (found) return found;
  }
  return undefined;
}

/** Secret values are left out: they may be kept in only one of the two places. */
function contentKey(item: CollectionItem): string {
  const { items } = redactCollectionSecrets({ id: '', name: '', items: [item] });
  return items[0] ? requestContentKey(items[0]) : '';
}

/**
 * A save writes the collection at once and the open tabs a moment later. When
 * Restura is killed in between, the tab comes back with the request from before
 * the save, looking saved. A tab without edits shows its saved item.
 */
function refreshTabs(): void {
  const collections = useCollectionStore.getState().collections;
  const { tabs } = useRequestStore.getState();
  const next = tabs.map((tab): RequestTab => {
    if (!tab.savedRequestId || tab.isDirty || isConnectionPresetMode(tab.modeOverride)) return tab;
    const { savedRequestId } = tab;
    const item = collections
      .map(({ items }) => findItem(items, savedRequestId))
      .find((found) => found !== undefined);
    if (!isTabRequest(item?.request)) return tab;
    if (contentKey(item) === contentKey({ ...item, request: tab.request })) return tab;
    return { ...tab, request: item.request };
  });
  if (next.some((tab, index) => tab !== tabs[index])) useRequestStore.setState({ tabs: next });
}

/** Runs {@link refreshTabs} once, when both stores have loaded. */
export function refreshTabsAtLaunch(): () => void {
  const stores = [useCollectionStore, useRequestStore];
  const stops = stores.map((store) => store.persist.onFinishHydration(run));
  const stop = () => {
    for (const unsubscribe of stops) unsubscribe();
  };
  function run(): void {
    if (!stores.every((store) => store.persist.hasHydrated())) return;
    stop();
    refreshTabs();
  }
  run();
  return stop;
}
