import type { ItemFiles } from '@shared/opencollection/item-files';
import {
  FOLDER_META,
  hasConflictMarkers,
  type UnreadableFile,
} from '@shared/opencollection/unreadable-files';
import { AlertTriangle, FileSearch, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { revealCollectionFile } from '@/store/lib/fileCollectionShell';
import { openFolder } from '@/store/lib/relinkFolder';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import type { CollectionItem } from '@/types';

const SHOWN = 3;

function problemText({ line, reason, kind }: UnreadableFile): string {
  const where = line ? `Line ${line}: ` : '';
  // A schema reason starts with a field name, which keeps its case.
  return (
    where + (kind === 'schema' || line ? reason : reason.replace(/^./, (c) => c.toUpperCase()))
  );
}

/** What becomes of the item the file belongs to, when the app has it. */
function keptText(path: string, name: string | undefined): string {
  if (!name) return '';
  return path.endsWith(FOLDER_META)
    ? `Changes in "${name}" stay in the app until it is fixed.`
    : `"${name}" is shown as it was before.`;
}

/** Requests the app goes on showing as they were, by the file that can't be read. */
function namesByFile(
  items: readonly CollectionItem[],
  files: ItemFiles,
  names = new Map<string, string>()
): Map<string, string> {
  for (const item of items) {
    const file = files[item.id];
    if (file) names.set(file, item.name);
    namesByFile(item.items ?? [], files, names);
  }
  return names;
}

/**
 * The files of a folder collection that Restura could not read. It stays until
 * they are fixed: a reload after the fix clears it.
 */
export function UnreadableFilesNotice({
  collectionId,
  onGit,
}: {
  collectionId: string;
  /** Opens the Git dialog, where a paused merge is resolved. */
  onGit?: () => void;
}) {
  const info = useFileCollectionStore((state) => state.fileCollections[collectionId]);
  const collection = useCollectionStore((state) =>
    state.collections.find(({ id }) => id === collectionId)
  );
  const [showAll, setShowAll] = useState(false);
  const [checking, setChecking] = useState(false);
  const files = info?.unreadableFiles ?? [];
  if (!info || !collection || files.length === 0) return null;
  const shownAs = namesByFile(collection.items, info.itemFiles ?? {});

  const reveal = async (path: string) => {
    const result = await revealCollectionFile(collectionId, path);
    if (!result.success) toast.error(`Could not show ${path}`, { description: result.error });
  };
  const checkAgain = async () => {
    setChecking(true);
    const result = await openFolder(info.directoryPath);
    setChecking(false);
    if (!result.success) toast.error('Could not reload the folder', { description: result.error });
  };
  const title =
    files.length === 1 ? '1 file could not be read' : `${files.length} files could not be read`;

  return (
    <fieldset
      aria-label={title}
      className="my-1 min-w-0 ml-3 mr-0.5 rounded-sp-btn border border-warning/30 bg-warning/5 p-2 text-sp-11"
    >
      <div className="flex items-center gap-1.5 text-warning">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 font-medium">{title}</span>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 shrink-0"
          aria-label="Check the files again"
          title="Check the files again"
          disabled={checking}
          onClick={() => void checkAgain()}
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
        </Button>
      </div>
      {files.slice(0, showAll ? undefined : SHOWN).map((file) => (
        <div key={file.path} className="mt-1 flex items-start gap-1">
          <div className="min-w-0 flex-1">
            <div className="break-all font-mono text-sp-text">{file.path}</div>
            <div className="break-words text-sp-muted">
              {problemText(file)}. {keptText(file.path, shownAs.get(file.path))}
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0"
            aria-label={`Show ${file.path} in its folder`}
            title="Show in its folder"
            onClick={() => void reveal(file.path)}
          >
            <FileSearch className="h-3 w-3" aria-hidden="true" />
          </Button>
        </div>
      ))}
      {files.length > SHOWN && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 h-6 px-1.5 text-sp-11"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? 'Show fewer' : `Show ${files.length - SHOWN} more`}
        </Button>
      )}
      {onGit && files.some(hasConflictMarkers) && (
        <Button variant="outline" size="sm" className="mt-1 h-6 px-1.5 text-sp-11" onClick={onGit}>
          Resolve in Git…
        </Button>
      )}
      <p className="mt-1 text-sp-muted">
        Fix {files.length === 1 ? 'it' : 'them'} in a text editor. Restura does not change{' '}
        {files.length === 1 ? 'this file' : 'these files'}.
      </p>
    </fieldset>
  );
}
