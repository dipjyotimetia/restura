import { toast } from 'sonner';
import { useRequestStore } from '@/store/useRequestStore';

/**
 * Tell the user that a send failed when `tabId`'s response pane shows why. While
 * that tab is open the pane is enough, so only screen readers are told; a tab in
 * the background gets a toast.
 */
export function reportSendFailure(
  tabId: string,
  message: string,
  announceError: ((error: string) => void) | undefined
): void {
  if (useRequestStore.getState().activeTabId === tabId) announceError?.(message);
  else toast.error(message);
}
