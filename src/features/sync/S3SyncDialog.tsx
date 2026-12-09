import type { Collection } from '@shared/types';
import { useEffect, useState } from 'react';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { COLLECTION_SYNC_FLAG, useFlag } from '@/lib/shared/feature-flags';
import { getElectronAPI } from '@/lib/shared/platform';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useSyncStore } from '@/store/useSyncStore';
import { BlankedSecretsNotice } from './BlankedSecretsNotice';
import { S3SyncStatus } from './S3SyncStatus';
import { S3_PRESETS, type S3PresetId } from './s3Presets';
import {
  bindCollectionToBucket,
  hasSessionCredentials,
  hydrateSyncBindings,
  installSyncCollectionCleanup,
  pullCollectionFromBucket,
  unlockSessionCredentials,
} from './s3SyncService';

/** Bucket sync is opt-in (settings) and can be vetoed by the kill-switch flag. */
export function useCollectionSyncEnabled(): boolean {
  const enabled = useSettingsStore((s) => s.settings.collectionSync?.enabled === true);
  const flag = useFlag(COLLECTION_SYNC_FLAG);
  return enabled && flag;
}

/**
 * Mounted once (collections sidebar). Opened from a collection's menu
 * ("Sync to bucket…") or the panel menu ("Pull a collection from a bucket…").
 * Renders nothing unless bucket sync is enabled in settings AND by the flag.
 */
let hydrated = false;

export function S3SyncDialogHost() {
  const enabled = useCollectionSyncEnabled();
  const target = useSyncStore((s) => s.dialog);
  const openDialog = useSyncStore((s) => s.openDialog);
  const collection = useCollectionStore((s) =>
    target?.mode === 'collection'
      ? s.collections.find((c) => c.id === target.collectionId)
      : undefined
  );
  // Load bindings (and their rollback state) once sync is on, so menus, the
  // unlock path and Sync now work after a restart or a reload.
  useEffect(() => {
    if (!enabled || hydrated) return;
    hydrated = true;
    hydrateSyncBindings().catch(() => {
      hydrated = false;
    });
  }, [enabled]);
  // Deleting a collection unbinds it (binding, base, notice, credential handles).
  useEffect(() => (enabled ? installSyncCollectionCleanup() : undefined), [enabled]);
  if (!enabled) return null;
  const notice = <BlankedSecretsNotice />;
  if (!target || (target.mode === 'collection' && !collection)) return notice;
  return (
    <>
      {notice}
      <S3SyncDialog
        key={target.mode === 'collection' ? target.collectionId : 'pull'}
        {...(collection ? { collection } : {})}
        open
        onOpenChange={(open) => {
          if (!open) openDialog(null);
        }}
      />
    </>
  );
}

/**
 * With `collection`: bind it (or, once bound, show status / Sync now; on web
 * re-enter the session credentials after a reload). Without: the pull flow,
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
  const desktop = Boolean(getElectronAPI());

  const choosePreset = (id: S3PresetId) => {
    const next = S3_PRESETS.find((p) => p.id === id);
    if (!next) return;
    setPresetId(id);
    setRegion(next.defaultRegion);
    setEndpoint(next.endpoint(next.id === 'r2' ? '' : next.defaultRegion));
  };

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
  const locked = Boolean(binding && collection && !hasSessionCredentials(collection.id));

  const submit = async () => {
    if (!preset) return;
    setBusy(true);
    try {
      if (locked && binding && collection) {
        unlockSessionCredentials(
          collection.id,
          {
            accessKeyId: accessKeyId.trim(),
            secretAccessKey,
            ...(sessionToken ? { sessionToken } : {}),
          },
          binding.encrypt ? passphrase : undefined
        );
        setSecretAccessKey('');
        setSessionToken('');
        setPassphrase('');
        setConfirm('');
        toast.success('Credentials entered for this session.');
        return;
      }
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

  if (binding && collection && !locked) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Bucket sync</DialogTitle>
            <DialogDescription>"{collection.name}" is bound to a bucket.</DialogDescription>
          </DialogHeader>
          <S3SyncStatus collection={collection} />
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
            <Field
              id="s3-remote-id"
              label="Collection id (shown in the binding of the device that synced it)"
              value={remoteId}
              onChange={setRemoteId}
            />
          )}
          <Field id="s3-endpoint" label="Endpoint" value={endpoint} onChange={setEndpoint} />
          <div className="grid grid-cols-2 gap-2">
            <Field id="s3-region" label="Region" value={region} onChange={setRegion} />
            <Field id="s3-bucket" label="Bucket" value={bucket} onChange={setBucket} />
          </div>
          <Field id="s3-prefix" label="Prefix" value={prefix} onChange={setPrefix} />
          <Field id="s3-akid" label="Access key ID" value={accessKeyId} onChange={setAccessKeyId} />
          <Field
            id="s3-secret"
            label="Secret access key"
            type="password"
            value={secretAccessKey}
            onChange={setSecretAccessKey}
          />
          <Field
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
              <Field
                id="s3-passphrase"
                label="Passphrase (8+ characters)"
                type="password"
                value={passphrase}
                onChange={setPassphrase}
              />
              <Field
                id="s3-passphrase-confirm"
                label="Confirm passphrase"
                type="password"
                value={confirm}
                onChange={setConfirm}
              />
              <p className="text-xs text-destructive" role="note">
                Restura cannot recover this passphrase. If you lose it, the synced data is lost.
                Share it with teammates out of band.
              </p>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {busy ? 'Working…' : locked ? 'Unlock' : collection ? 'Bind bucket' : 'Pull'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  type = 'text',
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'password';
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        value={value}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
