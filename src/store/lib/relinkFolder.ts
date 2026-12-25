/** Find a folder collection again whose folder was moved, or whose drive is back. */
import { getElectronAPI } from '@/lib/shared/platform';
import { isCleanFileCollection } from '../fileReloadGuard';
import { useCollectionStore } from '../useCollectionStore';
import {
  type FileCollectionInfo,
  openCollectionFromDirectory,
  startWatching,
  useFileCollectionStore,
} from '../useFileCollectionStore';
import { keepUnsavedAtLaunch } from './fileCollectionPersistence';

/**
 * Use `directoryPath` for the collection from now on, with its tabs and what it
 * holds here. Edits that are not in the folder are asked about, never dropped.
 * Returns what went wrong, or null.
 */
export async function relinkFolder(
  collectionId: string,
  directoryPath: string
): Promise<string | null> {
  const electron = getElectronAPI()?.collections;
  const { fileCollections } = useFileCollectionStore.getState();
  const info = fileCollections[collectionId];
  if (!electron || !info) return 'Not a file collection';
  const isTaken = Object.values(fileCollections).some(
    (other) => other !== info && other.directoryPath === directoryPath
  );
  if (isTaken) return 'That folder is already open as another collection.';
  const found = await electron.loadFromDirectory(directoryPath);
  if (!found.success) return found.error ?? 'Could not read the folder';
  if (directoryPath !== info.directoryPath) await electron.unwatchDirectory(info.directoryPath);

  const isClean = isCleanFileCollection(info);
  const relinked: FileCollectionInfo = {
    ...info,
    directoryPath,
    folderMissing: false,
    syncState: isClean ? 'synced' : 'modified',
    error: undefined,
  };
  useFileCollectionStore.setState((state) => ({
    fileCollections: { ...state.fileCollections, [collectionId]: relinked },
  }));
  if (isClean) {
    const opened = await openCollectionFromDirectory(directoryPath);
    if (!opened.success) return opened.error ?? 'Could not read the folder';
  } else keepUnsavedAtLaunch(useFileCollectionStore.getState(), relinked);
  if (!useFileCollectionStore.getState().getFileInfo(collectionId)?.isWatching) {
    await startWatching(collectionId, directoryPath);
  }
  return null;
}

/** The "Open folder" action. One that was missing is found again first, which asks about edits. */
export async function openFolder(
  directoryPath: string
): ReturnType<typeof openCollectionFromDirectory> {
  const { fileCollections } = useFileCollectionStore.getState();
  const missing = Object.values(fileCollections).find(
    (info) => info.directoryPath === directoryPath && info.folderMissing
  );
  if (!missing) return openCollectionFromDirectory(directoryPath);
  const error = await relinkFolder(missing.collectionId, directoryPath);
  if (error) return { success: false, error };
  const collection = useCollectionStore.getState().getCollectionById(missing.collectionId);
  return { success: true, ...(collection && { collection }) };
}
