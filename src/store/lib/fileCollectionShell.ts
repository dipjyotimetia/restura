/** Folder collections in the system's own windows: its file manager and folder picker. */
import { getElectronAPI } from '@/lib/shared/platform';
import { useFileCollectionStore } from '../useFileCollectionStore';

/** Show one file of a collection in the system's file manager. */
export async function revealCollectionFile(
  collectionId: string,
  relativePath: string
): Promise<{ success: boolean; error?: string }> {
  const info = useFileCollectionStore.getState().getFileInfo(collectionId);
  const electron = getElectronAPI()?.collections;
  if (!electron || !info) return { success: false, error: 'Not a file collection' };
  return electron.openInExplorer(`${info.directoryPath}/${relativePath}`);
}

// Open collection directory in file explorer
export async function openCollectionInExplorer(collectionId: string): Promise<void> {
  const electron = getElectronAPI()?.collections;
  const fileStore = useFileCollectionStore.getState();
  const fileInfo = fileStore.getFileInfo(collectionId);

  if (electron && fileInfo) {
    await electron.openInExplorer(fileInfo.directoryPath);
  }
}

// Select a directory for a new file collection
export async function selectCollectionDirectory(): Promise<string | null> {
  const electron = getElectronAPI()?.collections;
  if (!electron) return null;

  const result = await electron.selectDirectory();
  if (!result.canceled && result.filePaths?.[0]) {
    return result.filePaths[0];
  }
  return null;
}
