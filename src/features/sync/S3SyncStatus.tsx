import type { SyncResolutions } from '@shared/sync/engine-types';
import type { Collection } from '@shared/types';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useSyncStore } from '@/store/useSyncStore';
import { SyncConflictResolver } from './SyncConflictResolver';
import { hasSessionCredentials, syncNow, unbindCollection } from './s3SyncService';

/**
 * Per-collection bucket sync status: last synced, Sync now, Disconnect, and
 * the conflict resolver when the last attempt stopped on conflicts. The
 * service reconciles any pulled collection into the collection store (local
 * ids, inline secrets and private variables kept) before committing the base.
 */
export function S3SyncStatus({ collection }: { collection: Collection }) {
  const binding = useSyncStore((s) => s.bindings[collection.id]);
  const runtime = useSyncStore((s) => s.runtime[collection.id]);
  if (!binding) return null;

  const run = async (resolutions?: SyncResolutions) => {
    try {
      const result = await syncNow(collection, resolutions);
      if (result.status === 'conflicts') {
        toast.warning(`${result.conflicts.length} file(s) changed on both sides. Resolve below.`);
        return;
      }
      toast.success(
        `Synced revision ${result.revision}.${
          result.redactedCount > 0 ? ` ${result.redactedCount} inline secret(s) stayed local.` : ''
        }`
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Sync failed.');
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
            {!hasSessionCredentials(collection.id) && ' · credentials needed for this session'}
          </div>
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => run()} disabled={runtime?.busy}>
            {runtime?.busy ? 'Syncing…' : 'Sync now'}
          </Button>
          <Button size="sm" variant="outline" onClick={disconnect} disabled={runtime?.busy}>
            Disconnect
          </Button>
        </div>
      </div>
      {runtime?.error && (
        <p className="text-xs text-destructive" role="alert">
          {runtime.error}
        </p>
      )}
      {runtime?.conflicts && runtime.conflicts.length > 0 && (
        <SyncConflictResolver conflicts={runtime.conflicts} onResolved={(r) => run(r)} />
      )}
    </section>
  );
}
