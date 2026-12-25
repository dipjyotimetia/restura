import { Button } from '@/components/ui/button';

interface ChangedFile {
  path: string;
  staged: string;
  unstaged: string;
}

/** Git's two-letter codes for a file with an open conflict. */
export function isUnmerged({ staged, unstaged }: ChangedFile): boolean {
  return staged === 'U' || unstaged === 'U' || ['AA', 'DD'].includes(staged + unstaged);
}

/** The staged or unstaged files of the Git dialog, each with its actions. */
export function GitChangeGroup({
  title,
  files,
  busy,
  merging,
  onAction,
  onDiff,
  onDiscard,
}: {
  title: string;
  files: ChangedFile[];
  busy: boolean;
  /** During a merge the index is the merge: only staging a resolved file is safe. */
  merging: boolean;
  onAction: (action: 'stage' | 'unstage', filePaths: string[]) => Promise<void>;
  onDiff: (filePath: string, staged: boolean) => Promise<void>;
  onDiscard: (filePath: string) => void;
}) {
  if (files.length === 0) return null;
  const staged = title === 'Staged';
  const canAct = !(merging && staged);
  return (
    <div className="rounded-sp-btn border border-sp-line divide-y divide-sp-line">
      <div className="flex items-center justify-between px-2.5 py-1 text-sp-11-5 text-sp-dim font-mono">
        {title}
        {files.length > 1 && canAct && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() =>
              void onAction(
                staged ? 'unstage' : 'stage',
                files.map((file) => file.path)
              )
            }
            className="h-6 px-2 text-sp-11-5 text-sp-accent"
          >
            {staged ? 'Unstage all' : 'Stage all'}
          </Button>
        )}
      </div>
      {files.map((file) => (
        <div key={`${title}:${file.path}`} className="flex items-center gap-2 px-2.5 py-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void onDiff(file.path, staged)}
            className="h-6 min-w-0 flex-1 justify-start px-1 font-mono text-sp-12 text-sp-text"
          >
            <span className="truncate">{file.path}</span>
          </Button>
          {canAct && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void onAction(staged ? 'unstage' : 'stage', [file.path])}
              className="h-6 px-2 text-sp-11-5 text-sp-accent"
            >
              {staged ? 'Unstage' : 'Stage'}
            </Button>
          )}
          {!merging && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => onDiscard(file.path)}
              className="h-6 px-2 text-sp-11-5 text-danger hover:text-danger"
            >
              Discard
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
