import { useCollectionStore } from '@/store/useCollectionStore';
import type { Collection, CollectionItem } from '@/types';

/**
 * The `request.id` of collection item `itemId`, or undefined. Inherited auth is
 * looked up by the saved request's id, while a connection tab (WebSocket, #894)
 * only knows the item it was opened from (`savedRequestId`); the two differ
 * once a connection is saved through Save to Collection.
 */
export function savedItemRequestId(
  itemId: string | undefined,
  collections: readonly Collection[] = useCollectionStore.getState().collections
): string | undefined {
  if (!itemId) return undefined;
  const walk = (items: CollectionItem[] | undefined): string | undefined => {
    for (const item of items ?? []) {
      if (item.id === itemId) return item.request?.id;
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
