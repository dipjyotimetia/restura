import { toast } from 'sonner';
import { useRequestStore } from '@/store/useRequestStore';

/**
 * Remove a params / headers row with an Undo toast. Undo re-inserts the row at
 * its old position in the tab it was removed from (even after a tab switch),
 * keeping any edits made to the other rows since.
 */
export function removeRowWithUndo(field: 'params' | 'headers', id: string, noun: string): void {
  const store = useRequestStore.getState();
  const tabId = store.activeTabId;
  const request = store.tabs.find((tab) => tab.id === tabId)?.request;
  if (!tabId || request?.type !== 'http') return;
  const rows = request[field];
  const index = rows.findIndex((row) => row.id === id);
  const removed = rows[index];
  if (!removed) return;
  if (!store.updateRequestForTab(tabId, { [field]: rows.filter((row) => row.id !== id) })) return;
  const name = removed.key.trim();
  toast.success(name ? `Removed ${noun} ${name}` : `Removed ${noun}`, {
    action: {
      label: 'Undo',
      onClick: () => {
        const current = useRequestStore.getState().tabs.find((tab) => tab.id === tabId)?.request;
        if (current?.type !== 'http') return;
        const list = current[field];
        if (list.some((row) => row.id === id)) return;
        const next = [...list];
        next.splice(Math.min(index, next.length), 0, removed);
        useRequestStore.getState().updateRequestForTab(tabId, { [field]: next });
      },
    },
  });
}
