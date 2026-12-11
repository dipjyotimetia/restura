import { useRequestStore } from '@/store/useRequestStore';
import type { HistoryItem } from '@/types';
import { isBrokerRequest, isStreamPresetRequest } from '@/types';
import { openBrokerPreset } from './brokerPresets';
import { openStreamPreset } from './streamPresets';

/**
 * Open a history entry's request snapshot in a fresh tab. History entries are
 * not saved requests: the tab must stay unlinked (no `savedRequestId`), so it
 * never focuses or saves back over a collection item, and every entry —
 * including older sends of a request that is already open — loads its own
 * snapshot. A streaming-session entry (#904) seeds a fresh connection tab
 * the way opening a saved connection does. Returns the tab id.
 */
export function openHistoryEntry(item: HistoryItem): string | Promise<string> {
  const { request } = item;
  if (isStreamPresetRequest(request)) return openStreamPreset(null, request);
  if (isBrokerRequest(request)) return openBrokerPreset(null, request);
  return useRequestStore.getState().openTab(request);
}
