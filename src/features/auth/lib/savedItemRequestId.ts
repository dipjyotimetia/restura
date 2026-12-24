import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { Collection, CollectionItem, RequestTab } from '@/types';

/** The collection item with this id, or undefined. */
export function savedItem(
  itemId: string | undefined,
  collections: readonly Collection[] = useCollectionStore.getState().collections
): CollectionItem | undefined {
  if (!itemId) return undefined;
  const walk = (items: CollectionItem[] | undefined): CollectionItem | undefined => {
    for (const item of items ?? []) {
      const found = item.id === itemId ? item : walk(item.items);
      if (found) return found;
    }
    return undefined;
  };
  for (const collection of collections) {
    const found = walk(collection.items);
    if (found) return found;
  }
  return undefined;
}

/**
 * The `request.id` of collection item `itemId`, or undefined. Inherited auth is
 * looked up by the saved request's id, while a connection tab (WebSocket, #894)
 * only knows the item it was opened from (`savedRequestId`); the two differ
 * once a connection is saved through Save to Collection.
 */
export function savedItemRequestId(
  itemId: string | undefined,
  collections?: readonly Collection[]
): string | undefined {
  return savedItem(itemId, collections)?.request?.id;
}

/** The item holding the request with this `request.id`, or undefined. */
export function itemIdOfRequest(
  requestId: string,
  collections: readonly Collection[] = useCollectionStore.getState().collections
): string | undefined {
  const walk = (items: CollectionItem[] | undefined): string | undefined => {
    for (const item of items ?? []) {
      if (item.type === 'request' && item.request?.id === requestId) return item.id;
      const found = walk(item.items);
      if (found) return found;
    }
    return undefined;
  };
  for (const collection of collections) {
    const found = walk(collection.items);
    if (found) return found;
  }
  return undefined;
}

/**
 * The `request.id` under which `requestId`'s folder / collection auth is found.
 * A tab duplicated or reopened from a saved request holds an id of its own (or
 * a stale one), so it borrows that item's; every other request keeps its own.
 */
export function authScopeRequestId(
  requestId: string,
  state: { tabs: readonly RequestTab[]; activeTabId: string | null } = useRequestStore.getState()
): string {
  const { tabs, activeTabId } = state;
  const tab =
    tabs.find((t) => t.id === activeTabId && t.request.id === requestId) ??
    tabs.find((t) => t.request.id === requestId);
  if (!tab?.originItemId || tab.savedRequestId) return requestId;
  return savedItemRequestId(tab.originItemId) ?? requestId;
}
