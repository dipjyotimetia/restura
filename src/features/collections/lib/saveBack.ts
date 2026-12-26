import { toast } from 'sonner';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { CollectionItem, Request, RequestTab } from '@/types';
import { isBrokerRequest, isConnectionPresetMode, isStreamPresetRequest } from '@/types';
import { snapshotBrokerTab, USERINFO_STRIPPED_WARNING } from './brokerPresets';
import { isNameTaken, siblingNamesOfItem } from './names';
import { askToReplaceNewer } from './replaceNewerPrompt';
import { snapshotStreamTab } from './streamPresets';

/**
 * Tabs whose save-back may target a connection preset (Kafka / MQTT #984,
 * WebSocket / Socket.IO #1209) rather than `request`. Their edits live in the
 * connection store and never mark the tab dirty, so they can always save.
 */
export function isConnectionPresetTab(
  tab: Pick<RequestTab, 'modeOverride' | 'savedRequestId'>
): boolean {
  return !!tab.savedRequestId && isConnectionPresetMode(tab.modeOverride);
}

/**
 * Whether the save shortcut has anything to do on `tab`. Connection tabs never
 * mark themselves dirty, so they can always save (or be saved a first time).
 */
export function canSaveTab(tab: Pick<RequestTab, 'isDirty' | 'modeOverride'>): boolean {
  return tab.isDirty || isConnectionPresetMode(tab.modeOverride);
}

/**
 * Save a tab back to its saved collection item — the ONE entry point for this
 * mutation (TabBar save button / menu and the mod+s shortcut). Saving back also
 * renames the item to the tab's name, so it refuses (with a toast) when that
 * name would collide with a sibling.
 *
 * A Kafka / MQTT tab linked to a preset (#984) re-snapshots its live connection
 * into the preset — same request id, so its secure-storage credential scope is
 * kept and refreshed. A WebSocket / Socket.IO tab linked to its saved item
 * (#1209) re-snapshots its connection the same way. Without `tab` (or for a
 * tab of another kind) a connection item is never overwritten with the tab's
 * HTTP placeholder.
 *
 * A tab whose saved item changed underneath it (`savedItemChanged`) asks first:
 * this returns false, and `onReplaced` runs once the user confirms and it saved.
 *
 * Returns true when saved; callers clear the tab's dirty flag on success.
 */
export function saveTabBackToCollection(
  request: Request,
  savedRequestId: string,
  tab?: Pick<RequestTab, 'id' | 'modeOverride' | 'savedItemChanged'>,
  onReplaced?: () => void
): boolean {
  const store = useCollectionStore.getState();
  if (tab?.savedItemChanged && store.getCollectionByItemId(savedRequestId)) {
    askToReplaceNewer({
      name: request.name,
      onReplace: () => {
        const { savedItemChanged: _confirmed, ...confirmed } = tab;
        if (!saveTabBackToCollection(request, savedRequestId, confirmed)) return;
        useRequestStore.getState().clearTabDirty(tab.id);
        onReplaced?.();
      },
    });
    return false;
  }
  const collection = store.getCollectionByItemId(savedRequestId);
  if (!collection) {
    toast.error('The saved collection request no longer exists');
    return false;
  }
  if (isNameTaken(request.name, siblingNamesOfItem(collection, savedRequestId))) {
    toast.error(`An item named "${request.name}" already exists at this level`);
    return false;
  }
  const existing = findItem(collection.items, savedRequestId);
  if (existing?.request && isBrokerRequest(existing.request)) {
    const snapshot =
      tab?.modeOverride === existing.request.type
        ? snapshotBrokerTab(tab, request.name, existing.request.id)
        : null;
    if (!snapshot) {
      // The tab's request is only an HTTP placeholder; writing it back would
      // replace the saved connection preset.
      toast.error('Open this Kafka or MQTT preset in its own tab to save changes to it');
      return false;
    }
    if (snapshot.strippedUserinfo) toast.warning(USERINFO_STRIPPED_WARNING);
    store.updateAnyCollectionItem(savedRequestId, {
      name: request.name,
      request: snapshot.request,
    });
    snapshot.persistSecrets().catch(() => {
      toast.error('Saved without credentials. Enter them again after opening the request.');
    });
    return true;
  }
  if (existing?.request && isStreamPresetRequest(existing.request)) {
    const snapshot =
      tab?.modeOverride === existing.request.type
        ? snapshotStreamTab(tab, request.name, existing.request.id)
        : null;
    if (!snapshot) {
      toast.error('Open this WebSocket or Socket.IO item in its own tab to save changes to it');
      return false;
    }
    store.updateAnyCollectionItem(savedRequestId, { name: request.name, request: snapshot });
    return true;
  }
  store.updateAnyCollectionItem(savedRequestId, { name: request.name, request });
  return true;
}

function findItem(items: CollectionItem[], id: string): CollectionItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const nested = item.items ? findItem(item.items, id) : undefined;
    if (nested) return nested;
  }
  return undefined;
}
