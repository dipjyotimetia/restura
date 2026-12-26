import { type SubmitEvent, useState } from 'react';
import { InlineStep } from '@/components/shared/InlineStep';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { BackupPreview, MigrationStatus } from '@/lib/shared/persistence/backup';

const MIN_BACKUP_PASSPHRASE_LENGTH = 8;

function PassphraseField({
  label,
  value,
  onChange,
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'new-password' | 'off';
}) {
  return (
    <label className="block space-y-1">
      <span>{label}</span>
      <Input
        type="password"
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function StepError({ children }: { children: string }) {
  return (
    <p role="alert" className="text-danger">
      {children}
    </p>
  );
}

export function ExportBackupStep({
  busy,
  onCancel,
  onExport,
}: {
  busy: boolean;
  onCancel: () => void;
  /** Empty passphrase means a plaintext backup. */
  onExport: (passphrase: string) => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const encrypting = passphrase.length > 0;
  const tooShort = encrypting && passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH;
  const mismatch = encrypting && passphrase !== confirm;
  const error = tooShort
    ? `Use at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters.`
    : mismatch
      ? 'The passphrases do not match.'
      : null;

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!error) onExport(passphrase);
  };

  return (
    <InlineStep label="Export backup" onCancel={onCancel}>
      <form onSubmit={submit} className="space-y-3">
        <p>
          Includes collections, environments, history and settings. Secrets in the keychain (tokens,
          passwords, key passphrases) are not exported: enter them again after restoring on another
          device.
        </p>
        <PassphraseField
          label="Passphrase (optional)"
          autoComplete="new-password"
          value={passphrase}
          onChange={setPassphrase}
        />
        {encrypting && (
          <PassphraseField
            label="Confirm passphrase"
            autoComplete="new-password"
            value={confirm}
            onChange={setConfirm}
          />
        )}
        <p>
          {encrypting
            ? 'If you lose the passphrase, the backup cannot be recovered.'
            : 'Without a passphrase anyone can read the file, and it can contain saved credentials.'}
        </p>
        {error && <StepError>{error}</StepError>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={busy || error !== null}>
            {encrypting ? 'Export encrypted backup' : 'Export unencrypted backup'}
          </Button>
        </div>
      </form>
    </InlineStep>
  );
}

export function RestorePassphraseStep({
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (passphrase: string) => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  return (
    <InlineStep label="Unlock backup" onCancel={onCancel}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (passphrase) onSubmit(passphrase);
        }}
        className="space-y-3"
      >
        <PassphraseField
          label="Backup passphrase"
          autoComplete="off"
          value={passphrase}
          onChange={setPassphrase}
        />
        {error && <StepError>{error}</StepError>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={busy || passphrase.length === 0}>
            Unlock backup
          </Button>
        </div>
      </form>
    </InlineStep>
  );
}

/** What the user should know about a kind of data in the backup; null: nothing. */
const MIGRATION_LABEL: Record<MigrationStatus, string | null> = {
  none: null,
  'will-run': 'Will be upgraded',
  'newer-than-app': 'Newer than this app',
  unknown: 'Version unknown',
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

export function RestorePreviewStep({
  preview,
  busy,
  onCancel,
  onConfirm,
}: {
  preview: BackupPreview;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <InlineStep label="Restore backup" onCancel={onCancel}>
      <div className="space-y-1">
        <p className="text-sp-13 font-medium text-sp-text">
          {preview.createdAt
            ? `Restore the backup from ${new Date(preview.createdAt).toLocaleString()}?`
            : 'Restore this backup?'}
        </p>
        <p>Restoring replaces the matching records on this device, then reloads the app.</p>
        {!preview.verified && (
          <p className="text-warning">
            This older backup has no integrity check, so it could not be verified.
          </p>
        )}
      </div>
      <div className="max-h-64 overflow-auto">
        <table className="w-full">
          <thead className="text-left">
            <tr>
              <th className="py-1 font-medium">Data</th>
              <th className="py-1 font-medium">Items</th>
              <th className="py-1" aria-label="Note" />
            </tr>
          </thead>
          <tbody className="text-sp-text">
            {preview.stores.map((s) => (
              <tr key={s.store} className="border-t border-sp-line">
                <td className="py-1">{STORE_LABEL[s.store] ?? s.store}</td>
                <td className="py-1 tabular-nums">{s.items}</td>
                <td className="py-1 text-sp-muted">{MIGRATION_LABEL[s.migration]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {preview.blocker && <StepError>{preview.blocker}</StepError>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          size="sm"
          disabled={busy || preview.blocker !== null}
          onClick={onConfirm}
        >
          Restore backup
        </Button>
      </div>
    </InlineStep>
  );
}
