import type { ItemFiles } from '@shared/opencollection/item-files';
import type { Collection } from '@/types';
import { useCollectionStore } from '../useCollectionStore';
import { diskReloadUpdates } from './diskReloadUpdates';
import { type ReloadedFiles, reconcileWithHeldItems } from './heldItems';
import { keepLocalVariables } from './localVariables';
import { refreshSavedTabs } from './refreshSavedTabs';

const EVERY_FILE_READ: ReloadedFiles = { previous: {}, loaded: {}, unreadable: [] };

/**
 * Replace an open file collection with its version from disk, open tabs
 * included. Returns which file each item is in now.
 */
export function adoptReloadedCollection(
  open: Collection,
  fromDisk: Collection,
  files = EVERY_FILE_READ
): ItemFiles {
  const itemFiles = reconcileWithHeldItems(open, fromDisk, files);
  keepLocalVariables(open, fromDisk);
  useCollectionStore.getState().updateCollection(open.id, diskReloadUpdates(fromDisk));
  refreshSavedTabs(open, fromDisk);
  return itemFiles;
}
