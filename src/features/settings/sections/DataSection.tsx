import { type ChangeEvent, useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { InlineConfirm } from '@/components/shared/InlineConfirm';
import { Button } from '@/components/ui/button';
import { useStorageMonitor } from '@/hooks/useStorageMonitor';
import {
  clearDexieStorage,
  exportDexieData,
  freezePersistence,
  importDexieData,
  inspectDexieBackup,
  secureDeleteAllDexieData,
  unfreezePersistence,
} from '@/lib/shared/dexie-storage';
import { downloadBlob } from '@/lib/shared/file-utils';
import {
  BackupError,
  type BackupPreview,
  isEncryptedBackup,
} from '@/lib/shared/persistence/backup';
import { FieldGroup, SectionHeader } from '../components/SettingsSectionPrimitives';
import { ExportBackupStep, RestorePassphraseStep, RestorePreviewStep } from './BackupSteps';

// Backups are exported decrypted so they can be restored after a reset,
// reinstall or on another machine, on desktop as well as web. A passphrase
// encrypts the whole file; without one it is plaintext.
const UNENCRYPTED_BACKUP_WARNING =
  'This backup is not encrypted and can contain saved credentials such as tokens and passwords. Store it securely and do not share it.';

export function DataSection() {
  // autoPrune:false: this only warns when storage runs out; don't silently
  // prune history just because the user opened the Data tab.
  const { status, checkStorage } = useStorageMonitor({ autoPrune: false });
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<null | 'clear' | 'secure'>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  // Restore flow: file text -> (passphrase) -> verified preview -> confirm. Nothing is
  // written, and persistence is not frozen, until the user confirms the preview.
  const [pending, setPending] = useState<{ text: string; passphrase?: string } | null>(null);
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [passphraseError, setPassphraseError] = useState<string | null>(null);
  const [preview, setPreview] = useState<BackupPreview | null>(null);

  const run = useCallback(
    async (action: () => Promise<void>, success: string, failPrefix: string): Promise<boolean> => {
      setBusy(true);
      try {
        await action();
        await checkStorage();
        toast.success(success);
        return true;
      } catch (e) {
        toast.error(`${failPrefix}: ${e instanceof Error ? e.message : 'Unknown error'}`);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [checkStorage]
  );

  // Import / clear / secure-delete rewrite Dexie out from under the in-memory
  // Zustand stores, which would otherwise re-persist their stale state over the
  // new rows. Reload once the success toast has had a moment to show so the
  // freshly persisted data is what boots.
  const reloadAfter = (ok: boolean) => {
    if (ok) setTimeout(() => window.location.reload(), 900);
    // Failed before the reload: the app keeps running, so let it persist again.
    else unfreezePersistence();
  };

  // Stop live stores re-persisting stale state before the action starts and
  // until the page reloads (S-11); the freeze is only lifted on failure.
  const frozen = (action: () => Promise<void>) => async () => {
    freezePersistence();
    await action();
  };

  const handleExport = (passphrase: string) => {
    setExportOpen(false);
    void run(
      async () =>
        downloadBlob(
          await exportDexieData(passphrase ? { passphrase } : {}),
          `restura-backup-${new Date().toISOString().split('T')[0]}.json`
        ),
      passphrase ? 'Encrypted backup exported' : 'Backup exported',
      'Export failed'
    ).then((ok) => {
      if (ok && !passphrase) toast.warning(UNENCRYPTED_BACKUP_WARNING);
    });
  };

  const resetRestore = () => {
    setPending(null);
    setNeedsPassphrase(false);
    setPassphraseError(null);
    setPreview(null);
  };

  // Read + verify only. Wrong passphrase, tampered or truncated files stop here.
  const inspect = async (text: string, passphrase?: string) => {
    setBusy(true);
    try {
      const result = await inspectDexieBackup(text, passphrase ? { passphrase } : {});
      setPending({ text, ...(passphrase ? { passphrase } : {}) });
      setNeedsPassphrase(false);
      setPassphraseError(null);
      setPreview(result);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Unknown error';
      if (e instanceof BackupError && e.code === 'decrypt-failed' && passphrase) {
        setPassphraseError(message);
      } else if (e instanceof BackupError && e.code === 'passphrase-required') {
        setPending({ text });
        setNeedsPassphrase(true);
      } else {
        resetRestore();
        toast.error(`Import failed: ${message}`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleImport = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setExportOpen(false);
    resetRestore();
    void (async () => {
      const text = await file.text();
      try {
        if (isEncryptedBackup(text)) {
          setPending({ text });
          setNeedsPassphrase(true);
          return;
        }
      } catch (err) {
        toast.error(`Import failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
        return;
      }
      await inspect(text);
    })();
  };

  const confirmRestore = () => {
    const job = pending;
    resetRestore();
    if (!job) return;
    void run(
      frozen(async () =>
        importDexieData(job.text, job.passphrase ? { passphrase: job.passphrase } : {})
      ),
      'Backup restored. Reloading…',
      'Import failed'
    ).then(reloadAfter);
  };

  const confirmDestructive = () => {
    const which = confirm;
    setConfirm(null);
    if (which === 'clear') {
      void run(frozen(clearDexieStorage), 'All data deleted. Reloading…', 'Delete failed').then(
        reloadAfter
      );
    } else if (which === 'secure') {
      void run(
        frozen(secureDeleteAllDexieData),
        'All data overwritten and deleted. Reloading…',
        'Delete failed'
      ).then(reloadAfter);
    }
  };

  return (
    <>
      <SectionHeader title="Data" />

      {status.message && (
        <p role="status" className="mt-4 text-sp-12 text-warning">
          {status.message}
        </p>
      )}

      <FieldGroup label="Backup">
        <div className="space-y-3 pt-2">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                resetRestore();
                setExportOpen(true);
              }}
            >
              Export backup
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              Import backup
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              onChange={handleImport}
              className="hidden"
              aria-label="Backup file"
            />
          </div>
          {exportOpen && (
            <ExportBackupStep
              busy={busy}
              onCancel={() => setExportOpen(false)}
              onExport={handleExport}
            />
          )}
          {needsPassphrase && (
            <RestorePassphraseStep
              busy={busy}
              error={passphraseError}
              onCancel={resetRestore}
              onSubmit={(passphrase) => pending && void inspect(pending.text, passphrase)}
            />
          )}
          {preview && (
            <RestorePreviewStep
              preview={preview}
              busy={busy}
              onCancel={resetRestore}
              onConfirm={confirmRestore}
            />
          )}
        </div>
      </FieldGroup>

      <FieldGroup label="Delete data">
        <div className="space-y-3 pt-2">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              className="text-danger"
              disabled={busy}
              onClick={() => setConfirm('clear')}
            >
              Delete all data
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="text-danger"
              disabled={busy}
              onClick={() => setConfirm('secure')}
            >
              Overwrite and delete all data
            </Button>
          </div>
          <InlineConfirm
            key={confirm}
            open={confirm !== null}
            onOpenChange={(open) => {
              if (!open) setConfirm(null);
            }}
            variant="destructive"
            title={confirm === 'secure' ? 'Overwrite and delete all data?' : 'Delete all data?'}
            description={`${
              confirm === 'secure'
                ? 'Overwrites every stored record with random data, for use on a shared machine, then deletes all'
                : 'Deletes all'
            } collections, history, environments and settings from this device. This cannot be undone.`}
            confirmText={confirm === 'secure' ? 'Overwrite and delete' : 'Delete data'}
            onConfirm={confirmDestructive}
          />
        </div>
      </FieldGroup>
    </>
  );
}
