import { forgetDeletedCollectionSync } from '@/features/sync/forgetDeletedCollection';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import type { CollectionItem, RequestTab } from '@/types';
import { reapBrokerPresetSecrets } from './brokerPresets';
import { countRequests } from './countRequests';

export function collectItemIds(items: CollectionItem[], ids = new Set<string>()): Set<string> {
  for (const item of items) {
    ids.add(item.id);
    if (item.items) collectItemIds(item.items, ids);
  }
  return ids;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * Confirm-dialog copy for deleting a collection: names it and spells out
 * everything `deleteCollectionWithCleanup` takes with it (requests, linked
 * workflows, collection-scoped environments) and what it leaves behind (open tabs, files on disk).
 */
export function describeCollectionDeletion(collectionId: string): string {
  const collection = useCollectionStore.getState().getCollectionById(collectionId);
  if (!collection) return 'Delete this collection? This action cannot be undone.';
  const workflowCount = useWorkflowStore
    .getState()
    .workflows.filter((workflow) => workflow.collectionId === collectionId).length;
  const environmentCount = useEnvironmentStore
    .getState()
    .environments.filter((environment) => environment.collectionId === collectionId).length;
  const fileInfo = useFileCollectionStore.getState().getFileInfo(collectionId);
  const extras = [
    ...(workflowCount > 0 ? [`its ${plural(workflowCount, 'linked workflow')}`] : []),
    ...(environmentCount > 0 ? [`its ${plural(environmentCount, 'environment')}`] : []),
  ];
  const requests = plural(countRequests(collection.items), 'request');
  const taken =
    extras.length === 0
      ? requests
      : `${[requests, ...extras.slice(0, -1)].join(', ')} and ${extras.at(-1)}`;
  let text = `Delete "${collection.name}" with ${taken}? Open tabs stay open as unsaved copies.`;
  if (fileInfo) {
    text += ` The files in ${fileInfo.directoryPath} stay on disk; Restura stops tracking them. This cannot be undone.`;
  }
  return text;
}

/** What detaching a tab removes from it, and the request it had then. */
type TabLink = Pick<RequestTab, 'isDirty' | 'request' | 'savedItemChanged'> & {
  savedRequestId: string;
};

/**
 * Undo for `detachTabsFromSavedRequests`: re-link tabs that still exist and
 * have not been linked elsewhere meanwhile. A tab whose request was edited
 * during the undo window stays dirty; an untouched one gets its old flag back.
 */
function relinkTabs(tabLinks: ReadonlyMap<string, TabLink>): void {
  if (tabLinks.size === 0) return;
  const relink = (tab: RequestTab): RequestTab => {
    const link = tabLinks.get(tab.id);
    if (!link || tab.savedRequestId) return tab;
    const untouched = tab.request === link.request;
    return {
      ...tab,
      savedRequestId: link.savedRequestId,
      isDirty: untouched ? link.isDirty : true,
      ...(link.savedItemChanged && { savedItemChanged: true }),
    };
  };
  useRequestStore.setState((state) => ({
    tabs: state.tabs.map(relink),
    closedTabs: state.closedTabs.map(relink),
  }));
}

/**
 * Bucket sync: unbind (binding, base, notice, stored bucket credentials). Like
 * the preset credentials, this waits for `finalize` on an undoable delete so
 * Undo restores a still-bound collection. The bucket itself is not touched.
 */
function reapBucketSync(collectionId: string): void {
  void forgetDeletedCollectionSync(collectionId).catch((error: unknown) => {
    console.warn(
      `[sync] could not unbind a deleted collection (${error instanceof Error ? error.name : 'unknown'})`
    );
  });
}

export interface CollectionDeletionUndo {
  /** Put the collection and its linked workflows back. */
  restore: () => void;
  /** The undo window closed: drop the stored preset and bucket credentials for good. */
  finalize: () => void;
}

/**
 * Delete a collection as one coordinated lifecycle operation. Historical
 * collection runs are intentionally untouched so past evidence remains
 * inspectable after its source collection is removed.
 *
 * With `undoable`, an in-memory (not file-backed) collection returns an
 * `undo` handle: preset credentials are reaped only on `finalize`, so
 * `restore` brings the collection back whole.
 */
export async function deleteCollectionWithCleanup(
  collectionId: string,
  options: { undoable?: boolean } = {}
): Promise<{ success: boolean; error?: string; undo?: CollectionDeletionUndo }> {
  const collectionStore = useCollectionStore.getState();
  const collection = collectionStore.getCollectionById(collectionId);
  if (!collection) return { success: false, error: 'Collection not found' };

  const fileStore = useFileCollectionStore.getState();
  const fileInfo = fileStore.getFileInfo(collectionId);
  if (fileInfo) {
    const collectionsApi = window.electron?.collections;
    if (!collectionsApi) return { success: false, error: 'Desktop collection bridge unavailable' };
    try {
      const stopped = await collectionsApi.unwatchDirectory(fileInfo.directoryPath);
      if (!stopped.success) {
        return { success: false, error: stopped.error ?? 'Failed to stop file watcher' };
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const workflowStore = useWorkflowStore.getState();
  const workflows = workflowStore.getWorkflowsByCollectionId(collectionId);
  const itemIds = collectItemIds(collection.items);
  // Remember each linked tab's link (open and recently-closed) so undo can
  // re-attach them; detaching strips savedRequestId and marks them dirty.
  const tabLinks = new Map<string, TabLink>();
  const requestState = useRequestStore.getState();
  for (const tab of [...requestState.tabs, ...requestState.closedTabs]) {
    if (tab.savedRequestId && itemIds.has(tab.savedRequestId)) {
      tabLinks.set(tab.id, {
        savedRequestId: tab.savedRequestId,
        isDirty: tab.isDirty === true,
        request: tab.request,
        ...(tab.savedItemChanged && { savedItemChanged: true }),
      });
    }
  }
  requestState.detachTabsFromSavedRequests(itemIds);
  workflowStore.removeWorkflowsByCollectionId(collectionId);
  if (fileInfo) fileStore.unregisterFileCollection(collectionId);
  collectionStore.removeCollection(collectionId);
  // Collection-scoped environments would otherwise be orphaned (and a replace
  // import would stack a second copy next to them).
  const environmentStore = useEnvironmentStore.getState();
  const previousActiveEnvironmentId = environmentStore.activeEnvironmentId;
  const environments = environmentStore.removeEnvironmentsByCollectionId(collectionId);

  if (!options.undoable || fileInfo) {
    // Kafka / MQTT presets: drop their stored credentials too (#984).
    reapBrokerPresetSecrets(collection.items);
    reapBucketSync(collectionId);
    return { success: true };
  }

  let settled = false;
  return {
    success: true,
    undo: {
      restore: () => {
        if (settled) return;
        settled = true;
        useCollectionStore.getState().addCollection(collection);
        relinkTabs(tabLinks);
        const { addWorkflow } = useWorkflowStore.getState();
        for (const workflow of workflows) addWorkflow(workflow);
        const envStore = useEnvironmentStore.getState();
        for (const environment of environments) envStore.addEnvironment(environment);
        if (
          envStore.activeEnvironmentId === null &&
          environments.some((environment) => environment.id === previousActiveEnvironmentId)
        ) {
          envStore.setActiveEnvironment(previousActiveEnvironmentId);
        }
      },
      finalize: () => {
        if (settled) return;
        settled = true;
        reapBrokerPresetSecrets(collection.items);
        reapBucketSync(collectionId);
      },
    },
  };
}
