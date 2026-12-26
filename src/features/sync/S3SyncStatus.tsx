import type { SyncResolutions } from '@shared/sync/engine-types';
import type { Collection } from '@shared/types';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { plural } from '@/lib/shared/plural';
import { useSyncStore } from '@/store/useSyncStore';
import { SecretConflictChoices } from './SecretConflictChoices';
import { SyncConflictResolver } from './SyncConflictResolver';
import {
  cancelSync,
  hasSessionCredentials,
  resolveApplyConflicts,
  syncNow,
  unbindCollection,
} from './s3SyncService';

/**
 * Per-collection bucket sync status: last synced, Sync now (Cancel while it
 * runs), Disconnect, and
 * the conflict resolver when the last attempt stopped on conflicts. The
 * service reconciles any pulled collection into the collection store (local
 * ids, inline secrets and private variables kept) before committing the base.
 */
export function S3SyncStatus({
  collection,
  onUpdateCredentials,
}: {
  collection: Collection;
  onUpdateCredentials: () => void;
}) {
  const binding = useSyncStore((s) => s.bindings[collection.id]);
  const runtime = useSyncStore((s) => s.runtime[collection.id]);
  if (!binding) return null;
  const locked = !hasSessionCredentials(collection.id);

  const run = async (resolutions?: SyncResolutions) => {
    try {
      const result = await syncNow(collection, resolutions);
      if (result.status === 'conflicts') {
        toast.warning(
          `${plural(result.conflicts.length, 'file')} changed on both sides. Resolve below.`
        );
        return;
      }
      if (result.status === 'secret-conflicts') {
        toast.warning(
          `${plural(result.conflicts.length, 'item')} holding local secrets changed remotely. Choose below.`
        );
        return;
      }
      toast.success(
        `Synced revision ${result.revision}.${
          result.redactedCount > 0
            ? ` ${plural(result.redactedCount, 'inline secret')} stayed local.`
            : ''
        }`
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Sync failed.');
    }
  };

  const choose = async (choices: Record<string, 'local' | 'remote'>) => {
    try {
      await resolveApplyConflicts(collection.id, choices);
      if (!useSyncStore.getState().runtime[collection.id]?.secretConflicts) {
        toast.success('Sync finished.');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Sync failed.');
    }
  };
  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(collection.id);
      toast.success('Collection id copied.');
    } catch {
      toast.error('Could not copy. Select the id and copy it instead.');
    }
  };
  const disconnect = async () => {
    try {
      await unbindCollection(collection.id);
      toast.success('Disconnected from the bucket. The bucket contents were not deleted.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not disconnect.');
    }
  };

  return (
    <section className="grid gap-2 text-sm" aria-label="Bucket sync">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="font-medium">
            {binding.bucket}/{binding.prefix} {binding.encrypt ? '(encrypted)' : ''}
          </div>
          <div className="text-xs text-muted-foreground">
            {binding.lastSyncedAt
              ? `Last synced ${new Date(binding.lastSyncedAt).toLocaleString()}`
              : 'Not synced yet'}
          </div>
          {locked && (
            <div className="text-xs text-warning">Enter the credentials to sync again.</div>
          )}
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => run()} disabled={runtime?.busy || locked}>
            {runtime?.busy ? 'Syncing…' : 'Sync now'}
          </Button>
          {runtime?.busy && (
            <Button size="sm" variant="ghost" onClick={() => cancelSync(collection.id)}>
              Cancel sync
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={disconnect} disabled={runtime?.busy}>
            Disconnect
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 break-all">
          Collection id <code className="select-all">{collection.id}</code>
        </span>
        <Button size="sm" variant="ghost" onClick={copyId}>
          Copy id
        </Button>
        {!locked && (
          <Button size="sm" variant="ghost" onClick={onUpdateCredentials} disabled={runtime?.busy}>
            Update credentials
          </Button>
        )}
      </div>
      {runtime?.error && (
        <p className="text-xs text-destructive" role="alert">
          {runtime.error}
        </p>
      )}
      {runtime?.secretConflicts && runtime.secretConflicts.length > 0 && (
        <SecretConflictChoices
          key={runtime.secretConflicts.map((c) => c.id).join('|')}
          conflicts={runtime.secretConflicts}
          onApply={(choices) => void choose(choices)}
        />
      )}
      {runtime?.conflicts && runtime.conflicts.length > 0 && (
        <SyncConflictResolver conflicts={runtime.conflicts} onResolved={(r) => run(r)} />
      )}
    </section>
  );
}
