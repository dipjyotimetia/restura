import { type SubmitEvent, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { BackupPreview, MigrationStatus } from '@/lib/shared/persistence/backup';

export const MIN_BACKUP_PASSPHRASE_LENGTH = 8;

/** What a backup contains, stated once so the export UI and the docs agree. */
export const BACKUP_SCOPE_NOTE =
  'Covers every locally stored collection, environment, history, setting and AI/protocol store on web, self-hosted and desktop. Secrets kept in the secure vault (tokens, passwords, key passphrases) are never exported; re-enter them after restoring on another device.';

/* ---------------------------------- export --------------------------------- */

interface ExportBackupDialogProps {
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  /** Empty passphrase means a plaintext backup. */
  onExport: (passphrase: string) => void;
}

export function ExportBackupDialog({
  open,
  busy,
  onOpenChange,
  onExport,
}: ExportBackupDialogProps) {
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const passphraseId = useId();
  const confirmId = useId();
  const encrypting = passphrase.length > 0;
  const tooShort = encrypting && passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH;
  const mismatch = encrypting && passphrase !== confirm;
  const error = tooShort
    ? `Use at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters.`
    : mismatch
      ? 'The passphrases do not match.'
      : null;

  const reset = () => {
    setPassphrase('');
    setConfirm('');
  };
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (error) return;
    onExport(passphrase);
    reset();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle>Export backup</DialogTitle>
            <DialogDescription>{BACKUP_SCOPE_NOTE}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1 text-sp-12">
            <Label htmlFor={passphraseId} className="text-sp-12 font-normal text-sp-muted">
              Passphrase (optional)
            </Label>
            <Input
              id={passphraseId}
              type="password"
              autoComplete="new-password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              aria-label="Backup passphrase"
            />
          </div>
          {encrypting && (
            <div className="space-y-1 text-sp-12">
              <Label htmlFor={confirmId} className="text-sp-12 font-normal text-sp-muted">
                Confirm passphrase
              </Label>
              <Input
                id={confirmId}
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                aria-label="Confirm backup passphrase"
              />
            </div>
          )}
          <p className="text-sp-11 text-sp-muted">
            {encrypting
              ? 'The file is encrypted with AES-256-GCM. If you lose the passphrase the backup cannot be recovered.'
              : 'Without a passphrase the file is plaintext and can contain saved credentials. Store it securely and do not share it.'}
          </p>
          {error && <p className="text-sp-11 text-danger">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || error !== null}>
              {encrypting ? 'Export encrypted' : 'Export unencrypted'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------ restore passphrase ------------------------- */

interface PassphraseDialogProps {
  open: boolean;
  busy: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (passphrase: string) => void;
}

export function RestorePassphraseDialog({
  open,
  busy,
  error,
  onOpenChange,
  onSubmit,
}: PassphraseDialogProps) {
  const [passphrase, setPassphrase] = useState('');
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setPassphrase('');
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (passphrase) onSubmit(passphrase);
          }}
          className="space-y-3"
        >
          <DialogHeader>
            <DialogTitle>Encrypted backup</DialogTitle>
            <DialogDescription>
              Enter the passphrase to read this backup. Nothing is changed until you confirm the
              restore.
            </DialogDescription>
          </DialogHeader>
          <Input
            type="password"
            autoComplete="off"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            aria-label="Backup passphrase"
          />
          {error && (
            <p role="alert" className="text-sp-11 text-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || passphrase.length === 0}>
              Unlock
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------ restore preview ---------------------------- */

const MIGRATION_LABEL: Record<MigrationStatus, string> = {
  none: 'up to date',
  'will-run': 'migration will run',
  'newer-than-app': 'newer than this app',
  unknown: 'version unknown',
};

const STORE_LABEL: Partial<Record<string, string>> = {
  collections: 'Collections',
  environments: 'Environments',
  globals: 'Global variables',
  history: 'History',
  settings: 'Settings',
  cookies: 'Cookies',
  workflows: 'Workflows',
  fileCollections: 'Folder collections',
  requestTabs: 'Open tabs',
  websocketConnections: 'WebSocket connections',
  sseConnections: 'SSE connections',
  mcpConnections: 'MCP connections',
  kafkaConnections: 'Kafka connections',
  mqttConnections: 'MQTT connections',
  socketioConnections: 'Socket.IO connections',
  console: 'Console',
  graphqlSchemas: 'GraphQL schemas',
  protoFiles: 'Proto files',
  aiChat: 'AI chats',
  aiLab: 'AI Lab',
  evalRuns: 'AI Lab evaluation runs',
  arenaRuns: 'AI Lab arena runs',
  collectionRuns: 'Collection runs',
  shareLinks: 'Share links',
};

interface RestorePreviewDialogProps {
  preview: BackupPreview | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function RestorePreviewDialog({
  preview,
  busy,
  onCancel,
  onConfirm,
}: RestorePreviewDialogProps) {
  const totalItems = preview?.stores.reduce((sum, s) => sum + s.items, 0) ?? 0;
  return (
    <Dialog open={preview !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        {preview && (
          <div className="space-y-3">
            <DialogHeader>
              <DialogTitle>Restore this backup?</DialogTitle>
              <DialogDescription>
                {preview.verified
                  ? 'Integrity check passed.'
                  : 'This is an older backup without an integrity manifest, so it could not be verified.'}{' '}
                Restoring replaces the matching records on this device, then reloads the app.
                {preview.createdAt
                  ? ` Created ${new Date(preview.createdAt).toLocaleString()}.`
                  : ''}
                {preview.appVersion ? ` App version ${preview.appVersion}.` : ''}
              </DialogDescription>
            </DialogHeader>
            <div className="max-h-64 overflow-auto rounded-sp-btn border border-sp-line">
              <table className="w-full text-sp-12">
                <thead className="text-left text-sp-muted">
                  <tr>
                    <th className="px-2 py-1 font-medium">Data</th>
                    <th className="px-2 py-1 font-medium">Items</th>
                    <th className="px-2 py-1 font-medium">Backup / app version</th>
                    <th className="px-2 py-1 font-medium">Migration</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.stores.map((s) => (
                    <tr key={s.store} className="border-t border-sp-line">
                      <td className="px-2 py-1">{STORE_LABEL[s.store] ?? s.store}</td>
                      <td className="px-2 py-1">{s.items}</td>
                      <td className="px-2 py-1 font-mono">
                        {s.persistVersion ?? '?'} / {s.currentVersion ?? '?'}
                      </td>
                      <td className="px-2 py-1">{MIGRATION_LABEL[s.migration]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sp-11 text-sp-muted">
              {preview.stores.length} kinds of data, {totalItems} items.
            </p>
            {preview.blocker && (
              <p role="alert" className="text-sp-11 text-danger">
                {preview.blocker}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onCancel}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busy || preview.blocker !== null}
                onClick={onConfirm}
              >
                Restore
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
