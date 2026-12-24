import type { Collection } from '@/types';
import { useCollectionStore } from '../useCollectionStore';
import { diskReloadUpdates } from './diskReloadUpdates';
import { reconcileCollectionIds } from './reconcileCollectionIds';
import { refreshSavedTabs } from './refreshSavedTabs';

/** Replace an open file collection with its version from disk, open tabs included. */
export function adoptReloadedCollection(open: Collection, fromDisk: Collection): void {
  reconcileCollectionIds(open, fromDisk);
  useCollectionStore.getState().updateCollection(open.id, diskReloadUpdates(fromDisk));
  refreshSavedTabs(open, fromDisk);
}
