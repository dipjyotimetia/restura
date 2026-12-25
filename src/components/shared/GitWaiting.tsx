import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { getElectronAPI } from '@/lib/shared/platform';
import { useGitNetworkOp } from '@/store/lib/gitNetworkOps';

/** A remote usually answers sooner; the line would only flash. */
const SHOW_AFTER_MS = 1500;

/**
 * What the Git dialog says while it has no facts yet (`reading`), or while a
 * command waits for the remote. A remote that never answers takes a minute to
 * give up on, so there is a way to stop it.
 */
export function GitWaiting({
  directoryPath,
  reading,
}: {
  directoryPath: string | null;
  reading: boolean;
}) {
  const op = useGitNetworkOp(directoryPath);
  const [slow, setSlow] = useState(false);
  const waiting = op !== null;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [waiting]);

  const cancel = async () => {
    if (!directoryPath) return;
    const result = await getElectronAPI()?.git.cancel(directoryPath);
    if (result?.ok && !result.cancelled) {
      toast.info('Git is not waiting for the remote right now.');
    }
  };

  if (!reading && !(op && slow)) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-sp-btn border border-sp-line p-2.5 text-sp-12 text-sp-muted"
    >
      <span className="flex-1">
        {op
          ? `${op} is still running and may be waiting for the remote…`
          : 'Reading the repository…'}
      </span>
      {op && (
        <Button variant="outline" size="sm" onClick={() => void cancel()}>
          Cancel {op}
        </Button>
      )}
    </div>
  );
}
