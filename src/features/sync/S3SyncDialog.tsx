import type { Collection } from '@shared/types';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { getElectronAPI } from '@/lib/shared/platform';
import { useSyncStore } from '@/store/useSyncStore';
import { DisconnectedBindingsCleanup } from './DisconnectedBindingsCleanup';
import { S3CredentialsForm } from './S3CredentialsForm';
import { S3SyncStatus } from './S3SyncStatus';
import { SyncField } from './SyncField';
import { S3_PRESETS, type S3PresetId } from './s3Presets';
import {
  bindCollectionToBucket,
  hasSessionCredentials,
  pullCollectionFromBucket,
} from './s3SyncService';

/**
 * With `collection`: bind it, or once bound show status / Sync now and the
 * credentials form (always on web after a reload, on request otherwise). Without: the pull flow,
 * which creates the collection from the bucket under its remote id.
 */
export function S3SyncDialog({
  collection,
  open,
  onOpenChange,
}: {
  collection?: Collection;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const binding = useSyncStore((s) => (collection ? s.bindings[collection.id] : undefined));
  const hasConflicts = useSyncStore((s) =>
    Boolean(collection && s.runtime[collection.id]?.conflicts?.length)
  );
  const [remoteId, setRemoteId] = useState('');
  const [presetId, setPresetId] = useState<S3PresetId>('aws');
  const preset = S3_PRESETS.find((p) => p.id === presetId) ?? S3_PRESETS[0];
  const [region, setRegion] = useState(preset?.defaultRegion ?? 'us-east-1');
  const [endpoint, setEndpoint] = useState(preset?.endpoint(region) ?? '');
  const [bucket, setBucket] = useState('');
  const [prefix, setPrefix] = useState('restura');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [sessionToken, setSessionToken] = useState('');
  const [encrypt, setEncrypt] = useState(true);
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingCredentials, setEditingCredentials] = useState(false);
  const desktop = Boolean(getElectronAPI());

  const choosePreset = (id: S3PresetId) => {
    const next = S3_PRESETS.find((p) => p.id === id);
    if (!next) return;
    setPresetId(id);
    setRegion(next.defaultRegion);
    setEndpoint(next.endpoint(next.id === 'r2' ? '' : next.defaultRegion));
  };

  // The endpoint the preset gave carries the region; one the user typed is left alone.
  const changeRegion = (next: string) => {
    if (preset && endpoint === preset.endpoint(region)) setEndpoint(preset.endpoint(next));
    setRegion(next);
  };

  const passphraseProblem =
    passphrase !== '' && passphrase.length < 8
      ? 'Use at least 8 characters.'
      : confirm !== '' && passphrase !== confirm
        ? 'The passphrases do not match.'
        : null;
  const passphraseOk = !encrypt || (passphrase.length >= 8 && passphrase === confirm);
  const canSubmit =
    bucket &&
    endpoint &&
    region &&
    accessKeyId &&
    secretAccessKey &&
    passphraseOk &&
    (collection || remoteId.trim()) &&
    !busy;

  const submit = async () => {
    if (!preset) return;
    setBusy(true);
    try {
      const input = {
        collectionId: collection ? collection.id : remoteId.trim(),
        endpoint: endpoint.trim(),
        region: region.trim(),
        bucket: bucket.trim(),
        prefix: prefix.trim(),
        addressing: preset.addressing,
        accessKeyId: accessKeyId.trim(),
        secretAccessKey,
        ...(sessionToken ? { sessionToken } : {}),
        encrypt,
        ...(encrypt ? { passphrase } : {}),
      };
      if (collection) await bindCollectionToBucket(input);
      else await pullCollectionFromBucket(input);
      setSecretAccessKey('');
      setSessionToken('');
      setPassphrase('');
      setConfirm('');
      setEditingCredentials(false);
      toast.success(
        collection
          ? `"${collection.name}" is bound to ${bucket}. Use Sync now to upload.`
          : `Pulled the collection from ${bucket}.`
      );
      if (!collection) onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not bind the bucket.');
    } finally {
      setBusy(false);
    }
  };

  if (binding && collection) {
    const locked = !hasSessionCredentials(collection.id);
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        {/* The three versions of a conflict sit side by side. */}
        <DialogContent className={hasConflicts ? 'max-w-4xl' : 'max-w-lg'}>
          <DialogHeader>
            <DialogTitle>Bucket sync</DialogTitle>
            <DialogDescription>"{collection.name}" is bound to a bucket.</DialogDescription>
          </DialogHeader>
          <S3SyncStatus
            collection={collection}
            onUpdateCredentials={() => setEditingCredentials(true)}
          />
          {(locked || editingCredentials) && (
            <S3CredentialsForm
              binding={binding}
              onDone={() => setEditingCredentials(false)}
              {...(locked ? {} : { onCancel: () => setEditingCredentials(false) })}
            />
          )}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {collection ? 'Sync to bucket' : 'Pull a collection from a bucket'}
          </DialogTitle>
          <DialogDescription>
            {collection
              ? `Sync "${collection.name}" to an S3-compatible bucket you own.`
              : 'Create a local copy of a collection someone synced to a bucket.'}{' '}
            Inline secrets and environments never leave this device.{' '}
            {desktop
              ? 'The secret key is kept in the system keychain.'
              : 'Credentials stay in memory for this session only; you will enter them again after a reload.'}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Storage provider">
            {S3_PRESETS.map((p) => (
              <Button
                key={p.id}
                type="button"
                size="sm"
                variant={p.id === presetId ? 'default' : 'outline'}
                role="radio"
                aria-checked={p.id === presetId}
                onClick={() => choosePreset(p.id)}
              >
                {p.label}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{preset?.hint}</p>
          {!collection && (
            <SyncField
              id="s3-remote-id"
              label="Collection id (shown under Bucket sync on the device that synced it)"
              value={remoteId}
              onChange={setRemoteId}
            />
          )}
          <SyncField id="s3-endpoint" label="Endpoint" value={endpoint} onChange={setEndpoint} />
          <div className="grid grid-cols-2 gap-2">
            <SyncField id="s3-region" label="Region" value={region} onChange={changeRegion} />
            <SyncField id="s3-bucket" label="Bucket" value={bucket} onChange={setBucket} />
          </div>
          <SyncField id="s3-prefix" label="Prefix" value={prefix} onChange={setPrefix} />
          <SyncField
            id="s3-akid"
            label="Access key ID"
            value={accessKeyId}
            onChange={setAccessKeyId}
          />
          <SyncField
            id="s3-secret"
            label="Secret access key"
            type="password"
            value={secretAccessKey}
            onChange={setSecretAccessKey}
          />
          <SyncField
            id="s3-token"
            label="Session token (optional)"
            type="password"
            value={sessionToken}
            onChange={setSessionToken}
          />
          <div className="flex items-center gap-2">
            <Switch id="s3-encrypt" checked={encrypt} onCheckedChange={setEncrypt} />
            <Label htmlFor="s3-encrypt">Encrypt on this device (AES-256-GCM)</Label>
          </div>
          {encrypt && (
            <>
              <SyncField
                id="s3-passphrase"
                label="Passphrase (8+ characters)"
                type="password"
                value={passphrase}
                onChange={setPassphrase}
              />
              <SyncField
                id="s3-passphrase-confirm"
                label="Confirm passphrase"
                type="password"
                value={confirm}
                onChange={setConfirm}
              />
              {passphraseProblem && (
                <p className="text-xs text-destructive" role="alert">
                  {passphraseProblem}
                </p>
              )}
              <p className="text-xs text-destructive" role="note">
                Restura cannot recover this passphrase. If you lose it, the synced data is lost.
                Share it with teammates out of band.
              </p>
            </>
          )}
        </div>
        <DialogFooter>
          {!collection && (
            <div className="mr-auto">
              <DisconnectedBindingsCleanup />
            </div>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {busy ? 'Working…' : collection ? 'Bind bucket' : 'Pull'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
