import { create } from 'zustand';
import { useRequestStore } from '@/store/useRequestStore';

/**
 * The last HTTP send a tab cancelled (in memory, not persisted).
 *
 * Cancelling leaves the tab's previous response in place, so the response pane
 * needs to know a cancel happened to say so. `responseId` is the response that
 * was on screen at cancel time: once a different response replaces it, the
 * marker is stale and the pane ignores it.
 */
export interface CancelledSend {
  elapsedMs: number;
  responseId?: string | undefined;
}

interface CancelledSendState {
  byTab: Record<string, CancelledSend>;
  mark: (tabId: string, info: CancelledSend) => void;
  clear: (tabId: string) => void;
}

export const useCancelledSendStore = create<CancelledSendState>()((set, get) => ({
  byTab: {},
  mark: (tabId, info) => set((s) => ({ byTab: { ...s.byTab, [tabId]: info } })),
  clear: (tabId) => {
    if (!(tabId in get().byTab)) return;
    set((s) => {
      const { [tabId]: _cleared, ...rest } = s.byTab;
      return { byTab: rest };
    });
  },
}));

/** The tab's cancel marker if it still applies to the response on screen. */
export function activeCancel(
  marker: CancelledSend | undefined,
  responseId: string | undefined
): CancelledSend | null {
  if (!marker) return null;
  return marker.responseId === responseId ? marker : null;
}

/** The active tab's cancel marker, if it still applies to the response on screen. */
export function useActiveCancel(
  tabId: string | undefined,
  responseId: string | undefined
): CancelledSend | null {
  const marker = useCancelledSendStore((s) => (tabId ? s.byTab[tabId] : undefined));
  return activeCancel(marker, responseId);
}

/** Mark `tabId`'s send as cancelled after `elapsedMs`, against the response it still shows. */
export function markCancelledSend(tabId: string, elapsedMs: number): void {
  const shown = useRequestStore.getState().tabs.find((t) => t.id === tabId)?.response;
  useCancelledSendStore.getState().mark(tabId, { elapsedMs, responseId: shown?.id });
}
