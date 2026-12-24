import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { SyncField } from './SyncField';
import { bindCollectionToBucket } from './s3SyncService';

/**
 * New credentials for a collection that is already bound: rotated keys, an
 * expired session token, a mistyped passphrase, or (web) the first sync after a
 * reload. Binds the same location again, which checks the keys against the
 * bucket and keeps the merge base and the last synced revision.
 */
export function S3CredentialsForm({
  binding,
  onDone,
  onCancel,
}: {
  binding: S3SyncBindingInfo;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const [accessKeyId, setAccessKeyId] = useState(binding.accessKeyId);
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [sessionToken, setSessionToken] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  // Bound without encryption to a bucket collection that turned out to be
  // encrypted: the sync asks for its passphrase, and this is where it goes.
  const encrypt = binding.encrypt || passphrase !== '';
  const canSubmit =
    accessKeyId.trim() && secretAccessKey && (!encrypt || passphrase.length >= 8) && !busy;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await bindCollectionToBucket({
        collectionId: binding.collectionId,
        endpoint: binding.endpoint,
        region: binding.region,
        bucket: binding.bucket,
        prefix: binding.prefix,
        addressing: binding.addressing,
        encrypt,
        accessKeyId: accessKeyId.trim(),
        secretAccessKey,
        ...(sessionToken ? { sessionToken } : {}),
        ...(encrypt ? { passphrase } : {}),
      });
      toast.success('Credentials updated.');
      onDone();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update the credentials.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="grid gap-3" aria-label="Bucket credentials" onSubmit={submit}>
      <SyncField
        id="s3-cred-akid"
        label="Access key ID"
        value={accessKeyId}
        onChange={setAccessKeyId}
      />
      <SyncField
        id="s3-cred-secret"
        label="Secret access key"
        type="password"
        value={secretAccessKey}
        onChange={setSecretAccessKey}
      />
      <SyncField
        id="s3-cred-token"
        label="Session token (optional)"
        type="password"
        value={sessionToken}
        onChange={setSessionToken}
      />
      <SyncField
        id="s3-cred-passphrase"
        label={
          binding.encrypt
            ? 'Passphrase already used for this bucket'
            : 'Passphrase (only if the collection in the bucket is encrypted)'
        }
        type="password"
        value={passphrase}
        onChange={setPassphrase}
      />
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" disabled={!canSubmit}>
          {busy ? 'Working…' : 'Save credentials'}
        </Button>
      </div>
    </form>
  );
}
