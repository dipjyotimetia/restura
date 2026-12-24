import { itemIdOfRequest } from '@/features/auth/lib/savedItemRequestId';
import { useRequestStore } from '@/store/useRequestStore';
import type { HistoryItem } from '@/types';
import { isBrokerRequest, isStreamPresetRequest } from '@/types';
import { openBrokerPreset } from './brokerPresets';
import { openStreamPreset } from './streamPresets';

/** Give an unlinked tab the variables and auth of the item the entry was sent from. */
function setTabOrigin(tabId: string, item: HistoryItem): string {
  // Entries written before `originItemId` still match by the saved request's id.
  const originItemId = item.originItemId ?? itemIdOfRequest(item.request.id);
  if (originItemId) {
    useRequestStore.setState((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, originItemId } : tab)),
    }));
  }
  return tabId;
}

/**
 * Open a history entry's request snapshot in a fresh tab. History entries are
 * not saved requests: the tab must stay unlinked (no `savedRequestId`), so it
 * never focuses or saves back over a collection item, and every entry —
 * including older sends of a request that is already open — loads its own
 * snapshot. It still sends with its collection's variables and inherited auth
 * (`originItemId`). A streaming-session entry (#904) seeds a fresh connection
 * tab the way opening a saved connection does. Returns the tab id.
 */
export function openHistoryEntry(item: HistoryItem): string | Promise<string> {
  const { request } = item;
  if (isStreamPresetRequest(request)) return setTabOrigin(openStreamPreset(null, request), item);
  if (isBrokerRequest(request)) {
    return openBrokerPreset(null, request).then((tabId) => setTabOrigin(tabId, item));
  }
  return setTabOrigin(useRequestStore.getState().openTab(request), item);
}
