import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { selectCollectionDirectory } from '@/store/lib/fileCollectionShell';
import { showConflicts } from '@/store/lib/folderConflicts';
import { relinkFolder } from '@/store/lib/relinkFolder';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';

interface Action {
  label: string;
  run: () => unknown;
}

/**
 * What keeps a folder collection from being saved until the user acts: its
 * folder is not there, or a question about two versions was put off.
 */
export function FolderProblemNotice({ collectionId }: { collectionId: string }) {
  const info = useFileCollectionStore((state) => state.fileCollections[collectionId]);
  const putOff = useFileCollectionStore((state) =>
    state.conflicts.find((c) => c.collectionId === collectionId && c.hidden)
  );
  const unregister = useFileCollectionStore((state) => state.unregisterFileCollection);
  const [busy, setBusy] = useState(false);
  if (!info || (!info.folderMissing && !putOff)) return null;

  const relink = async (directoryPath: string | null) => {
    if (!directoryPath) return;
    setBusy(true);
    const error = await relinkFolder(collectionId, directoryPath).finally(() => setBusy(false));
    if (error) toast.error('Could not use the folder', { description: error });
  };
  const keepInApp = async () => {
    await window.electron?.collections?.unwatchDirectory(info.directoryPath);
    unregister(collectionId);
  };
  const actions: Action[] = info.folderMissing
    ? [
        { label: 'Locate…', run: async () => relink(await selectCollectionDirectory()) },
        { label: 'Check again', run: () => relink(info.directoryPath) },
        { label: 'Keep in the app only', run: keepInApp },
      ]
    : [{ label: 'Resolve…', run: () => showConflicts(collectionId) }];
  const title = info.folderMissing
    ? 'The folder is missing'
    : putOff?.unsavedOnly
      ? 'Changes are not in the folder'
      : 'Files changed on disk';

  return (
    <fieldset
      aria-label={title}
      className="my-1 min-w-0 ml-3 mr-0.5 rounded-sp-btn border border-warning/30 bg-warning/5 p-2 text-sp-11"
    >
      <div className="flex items-center gap-1.5 text-warning">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 font-medium">{title}</span>
      </div>
      <p className="mt-1 text-sp-muted">
        {info.folderMissing ? (
          <>
            <span className="break-all font-mono text-sp-text">{info.directoryPath}</span> was moved
            or deleted, or its drive is not connected. The collection is still here.
          </>
        ) : (
          'Nothing is saved to the folder until you choose a version.'
        )}
      </p>
      <div className="mt-1 flex flex-wrap gap-1">
        {actions.map(({ label, run }) => (
          <Button
            key={label}
            variant="outline"
            size="sm"
            className="h-6 px-1.5 text-sp-11"
            disabled={busy}
            onClick={() => void run()}
          >
            {label}
          </Button>
        ))}
      </div>
    </fieldset>
  );
}
