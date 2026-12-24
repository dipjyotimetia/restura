import { postmanV3SafeFileName } from '@shared/collections/postman';
import { toast } from 'sonner';
import { downloadBlob } from '@/lib/shared/file-utils';
import { getElectronAPI } from '@/lib/shared/platform';

/**
 * Save a Bruno export: `<picked>/<collection>/` on desktop, a zip download on
 * the web. A folder of that name that holds files is only replaced after
 * `confirmReplace`, so an export never lands on top of another collection.
 * Returns false when cancelled or failed (a failure is shown).
 */
export async function saveBrunoExport(
  collectionName: string,
  files: Array<{ relativePath: string; content: string }>,
  confirmReplace: (folder: string, directory: string, files: string) => Promise<boolean>
): Promise<boolean> {
  const api = getElectronAPI()?.collections;
  if (!api) {
    const { zipEntries } = await import('@/lib/shared/zip-utils');
    downloadBlob(await zipEntries(files), `${collectionName}.bruno.zip`, 'application/zip');
    return true;
  }
  try {
    const picked = await api.selectDirectory();
    const directory = picked.filePaths?.[0];
    if (picked.canceled || !directory) return false;

    const root = postmanV3SafeFileName(collectionName);
    const existing = await api.inspectExportTarget(directory, root);
    if (existing.nonEmpty && !(await confirmReplace(root, directory, 'Bruno files'))) return false;

    const entries = files.map((file) => ({
      ...file,
      relativePath: `${root}/${file.relativePath}`,
    }));
    const saved = existing.nonEmpty
      ? await api.saveBrunoToDirectory(entries, directory, {
          replace: { layout: 'bruno', subdir: root },
        })
      : await api.saveBrunoToDirectory(entries, directory);
    if (!saved.success) {
      toast.error(saved.error ?? 'Bruno export failed');
      return false;
    }
    toast.success(`Exported ${entries.length} files to ${directory}/${root}`);
    return true;
  } catch (error) {
    toast.error(`Bruno export failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
