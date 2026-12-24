import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import { toast } from 'sonner';
import {
  type Collection,
  type CollectionItem,
  isConnectionPresetMode,
  isTabRequest,
  type RequestTab,
} from '@/types';
import { useRequestStore } from '../useRequestStore';
import { requestContentKey } from './requestContentKey';

function requestItems(collection: Collection): Map<string, CollectionItem> {
  const found = new Map<string, CollectionItem>();
  const walk = (items: readonly CollectionItem[]): void => {
    for (const item of items) {
      if (item.type === 'request') found.set(item.id, item);
      if (item.items) walk(item.items);
    }
  };
  walk(collection.items);
  return found;
}

function refresh(before: Collection, after: Collection): void {
  const current = requestItems(after);
  // Compared without secret values: disk never holds them, so a value that is
  // only in this renderer does not mean that the request changed.
  const previousKeys = requestItems(redactCollectionSecrets(before));
  const currentKeys = requestItems(redactCollectionSecrets(after));
  const changed = new Set<string>();
  const removed = new Set<string>();
  for (const [id, item] of previousKeys) {
    const next = currentKeys.get(id);
    if (!next) removed.add(id);
    else if (requestContentKey(item) !== requestContentKey(next)) changed.add(id);
  }
  if (changed.size === 0 && removed.size === 0) return;

  const heldBack: string[] = [];
  const update = (tab: RequestTab): RequestTab => {
    if (!tab.savedRequestId || !changed.has(tab.savedRequestId)) return tab;
    const next = current.get(tab.savedRequestId)?.request;
    // A Kafka / MQTT / WebSocket / Socket.IO tab keeps its edits in its
    // connection, not in `isDirty`, so it is never replaced from here.
    if (tab.isDirty || isConnectionPresetMode(tab.modeOverride) || !isTabRequest(next)) {
      heldBack.push(tab.request.name);
      return { ...tab, savedItemChanged: true };
    }
    return { ...tab, request: next };
  };
  const store = useRequestStore.getState();
  if (changed.size > 0) {
    const closedTabs = store.closedTabs.map(update);
    heldBack.length = 0; // Closed tabs ask when they are reopened and saved.
    useRequestStore.setState({ tabs: store.tabs.map(update), closedTabs });
  }
  if (removed.size > 0) store.detachTabsFromSavedRequests(removed);
  if (heldBack.length > 0) {
    const [first] = heldBack;
    toast.warning(
      heldBack.length === 1
        ? `"${first}" was changed outside this tab`
        : `${heldBack.length} open requests were changed outside their tabs`,
      {
        id: `saved-item-changed:${after.id}`,
        description: 'Your edits are kept. Restura asks before a save replaces the newer version.',
      }
    );
  }
}

/**
 * A saved collection was replaced from outside the tabs (disk reload, folder
 * merge, bucket sync): bring the tabs opened from it along. An unedited tab
 * shows the new version, an edited one is marked so that saving it asks before
 * it replaces the newer version, and the tab of a removed request is unlinked.
 */
export function refreshSavedTabs(before: Collection, after: Collection): void {
  if (useRequestStore.persist.hasHydrated()) {
    refresh(before, after);
    return;
  }
  const stop = useRequestStore.persist.onFinishHydration(() => {
    stop();
    refresh(before, after);
  });
}
