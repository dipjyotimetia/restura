import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { CollectionItem } from '@/types';

type SavedRequest = NonNullable<CollectionItem['request']>;

function requestById(items: readonly CollectionItem[], id: string): SavedRequest | undefined {
  for (const item of items) {
    const found = item.id === id ? item.request : requestById(item.items ?? [], id);
    if (found) return found;
  }
  return undefined;
}

/**
 * The saved item behind a connection's tab. Its message stands in for a missing
 * composer draft, so that a Save never replaces it with an empty one.
 */
export function linkedPreset<T extends SavedRequest['type']>(
  type: T,
  connectionByTabId: Readonly<Record<string, string>>,
  connectionId: string | null
): Extract<SavedRequest, { type: T }> | undefined {
  if (!connectionId) return undefined;
  const tab = useRequestStore
    .getState()
    .tabs.find((candidate) => connectionByTabId[candidate.id] === connectionId);
  if (!tab?.savedRequestId) return undefined;
  for (const { items } of useCollectionStore.getState().collections) {
    const request = requestById(items, tab.savedRequestId);
    if (request) {
      return request.type === type ? (request as Extract<SavedRequest, { type: T }>) : undefined;
    }
  }
  return undefined;
}
