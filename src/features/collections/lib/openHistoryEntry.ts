import { useRequestStore } from '@/store/useRequestStore';
import type { HistoryItem } from '@/types';

/**
 * Open a history entry's request snapshot in a fresh tab. History entries are
 * not saved requests: the tab must stay unlinked (no `savedRequestId`), so it
 * never focuses or saves back over a collection item, and every entry —
 * including older sends of a request that is already open — loads its own
 * snapshot.
 */
export function openHistoryEntry(item: HistoryItem): string {
  return useRequestStore.getState().openTab(item.request);
}
