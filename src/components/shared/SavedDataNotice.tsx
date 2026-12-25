import { type ReactElement, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { databaseWorks } from '@/lib/shared/persistence/failedWrites';
import { checkSavedData } from '@/lib/shared/persistence/savedDataCheck';
import {
  isSaveFailing,
  STORAGE_READ_FAILED_EVENT,
  STORAGE_SAVE_STATE_EVENT,
} from '@/lib/shared/persistence/storageEvents';
import { getElectronAPI } from '@/lib/shared/platform';
import type { SavedDataProblem } from '../../../electron/types/electron-api';

const RECHECK_MS = 5_000;
const SAVE_FAILING_TOAST = 'storage-save-failing';

/** What is in each encrypted store file, in the user's words. */
const STORE_CONTENTS: Record<string, string> = {
  'restura-encrypted-store': 'saved sign-in tokens and the key to your saved data',
  'restura-secret-handles': 'the secrets under Settings > Keychain secrets',
  'restura-vault': 'secret variables',
  'restura-external-secret-profiles': 'external secret manager profiles',
  'restura-mcp-stdio-consent': 'the local MCP servers you allowed',
};

/** One lasting toast while saving fails, replaced by a short one once it works again. */
function useSaveFailingToast(): void {
  useEffect(() => {
    const show = () => {
      if (isSaveFailing()) {
        toast.error('Your changes are not being saved', {
          id: SAVE_FAILING_TOAST,
          duration: Infinity,
          description:
            'Restura cannot write to its database. The disk may be full or read-only. Keep Restura open: it keeps trying and saves everything once it can.',
        });
        return;
      }
      toast.success('Saving works again', {
        id: SAVE_FAILING_TOAST,
        duration: 8_000,
        description: 'Everything you changed in the meantime was saved.',
      });
    };
    window.addEventListener(STORAGE_SAVE_STATE_EVENT, show);
    if (isSaveFailing()) show();
    return () => window.removeEventListener(STORAGE_SAVE_STATE_EVENT, show);
  }, []);
}

function useResetFilesToast(): void {
  useEffect(() => {
    const api = getElectronAPI()?.savedData;
    if (!api) return;
    const show = async () => {
      const { folder, files } = await api.resetFiles();
      for (const { store, keptAs } of files) {
        toast.error('A damaged file was replaced by an empty one', {
          id: `storage-reset-${store}`,
          duration: Infinity,
          description: `It held ${STORE_CONTENTS[store] ?? store}, which you need to enter again. The damaged file was kept as ${keptAs} in ${folder}.`,
        });
      }
    };
    const showSafely = () => void show().catch(() => undefined);
    showSafely();
    return api.onFileReset(showSafely);
  }, []);
}

function useSavedDataProblem(): [SavedDataProblem | null, () => void] {
  const [problem, setProblem] = useState<SavedDataProblem | null>(null);
  const dismissed = useRef(false);
  useEffect(() => {
    let mounted = true;
    const check = () =>
      void checkSavedData()
        .then((result) => {
          if (mounted && !dismissed.current) setProblem(result.problem);
        })
        .catch(() => undefined);
    check();
    window.addEventListener(STORAGE_READ_FAILED_EVENT, check);
    // Reopened after a failure: the browser may have replaced it by an empty one.
    const checkReopened = () => {
      if (!isSaveFailing()) check();
    };
    window.addEventListener(STORAGE_SAVE_STATE_EVENT, checkReopened);
    return () => {
      mounted = false;
      window.removeEventListener(STORAGE_SAVE_STATE_EVENT, checkReopened);
      window.removeEventListener(STORAGE_READ_FAILED_EVENT, check);
    };
  }, []);

  // While the notice is up nothing can be changed, so once an unreadable
  // database answers again, load it.
  const unopenable = problem?.kind === 'unopenable';
  useEffect(() => {
    if (!unopenable) return;
    let failedBefore = false;
    const timer = setInterval(() => {
      void databaseWorks().then((works) => {
        if (works && failedBefore) window.location.reload();
        failedBefore ||= !works;
      });
    }, RECHECK_MS);
    return () => clearInterval(timer);
  }, [unopenable]);

  const dismiss = () => {
    dismissed.current = true;
    setProblem(null);
    void getElectronAPI()?.savedData?.dismiss();
  };
  return [problem, dismiss];
}

/**
 * Tells the user when their saved data is gone, cannot be opened, or is not
 * being saved, and offers the way back.
 */
export function SavedDataNotice(): ReactElement | null {
  useSaveFailingToast();
  useResetFilesToast();
  const [problem, dismiss] = useSavedDataProblem();
  if (!problem) return null;

  const { kind, folder } = problem;
  const unopenable = kind === 'unopenable';
  const copyDate = problem.copyMadeAt && new Date(problem.copyMadeAt).toLocaleString();
  const restart = (choice: 'restore' | 'start-empty') => {
    getElectronAPI()
      ?.savedData?.restart(choice)
      .catch((error: unknown) => {
        toast.error('Could not restart', {
          description: error instanceof Error ? error.message : String(error),
        });
      });
  };
  const continueAnyway = () => {
    dismiss();
    if (unopenable) {
      toast.warning('Your changes are not being saved', {
        id: SAVE_FAILING_TOAST,
        duration: Infinity,
        description: 'Your saved data could not be opened. Reload to try again.',
        action: { label: 'Reload', onClick: () => window.location.reload() },
      });
    }
  };
  const restoreBackup = () => {
    dismiss();
    window.dispatchEvent(new CustomEvent('restura:open-settings', { detail: 'data' }));
  };

  return (
    <AlertDialog open>
      <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {unopenable ? 'Your saved data cannot be opened' : 'Your saved data was damaged'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {unopenable
              ? 'Your collections, environments, history and settings could not be loaded. Nothing was deleted, but changes made now will not be saved. The disk may be full or read-only, or a file may be damaged.'
              : 'Your collections, environments, history and settings could not be read any more, for example after a power cut or a full disk. Restura had to start an empty database.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2 text-sp-13 text-sp-muted">
          {folder && (
            <p>
              {unopenable ? 'The data is in ' : 'The damaged files were kept in '}
              <span className="select-text break-all font-mono text-sp-12 text-sp-text">
                {folder}
              </span>
            </p>
          )}
          {copyDate && (
            <p>
              Restura has a copy from {copyDate}. Restoring it restarts Restura; anything changed
              after that time is not in it.
            </p>
          )}
        </div>
        <AlertDialogFooter className="sm:flex-wrap">
          <Button variant="ghost" onClick={continueAnyway}>
            {unopenable ? 'Continue without saving' : 'Continue empty'}
          </Button>
          {unopenable && folder && (
            <Button variant="outline" onClick={() => restart('start-empty')}>
              Set aside and start empty
            </Button>
          )}
          {!unopenable && (
            <Button variant="outline" onClick={restoreBackup}>
              Restore a backup file
            </Button>
          )}
          {unopenable && (
            <Button
              variant={copyDate ? 'outline' : 'default'}
              onClick={() => window.location.reload()}
            >
              Try again
            </Button>
          )}
          {copyDate && <Button onClick={() => restart('restore')}>Restore the copy</Button>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
