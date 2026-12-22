import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { findDisconnectedBindings, removeDisconnectedBindings } from './s3SyncService';

/**
 * "Remove disconnected sync bindings…": bindings whose collection is gone
 * everywhere (this window and a fresh read of the saved collections), e.g.
 * when app data was cleared or restored without going through the delete flow
 * (a delete removes its binding itself, even while bucket sync is off). Lists them and removes them
 * (binding, base, stored credentials) only after the user confirms; the
 * bucket is never touched. Nothing is removed automatically.
 */
export function DisconnectedBindingsCleanup() {
  const [orphans, setOrphans] = useState<S3SyncBindingInfo[] | null>(null);
  const [busy, setBusy] = useState(false);

  const look = async () => {
    setBusy(true);
    try {
      setOrphans(await findDisconnectedBindings());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not read the bindings.');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!orphans) return;
    setBusy(true);
    try {
      const removed = await removeDisconnectedBindings(orphans.map((b) => b.collectionId));
      toast.success(
        `Removed ${removed.length} disconnected binding(s). The bucket was not changed.`
      );
      setOrphans(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not remove the bindings.');
    } finally {
      setBusy(false);
    }
  };

  if (orphans === null) {
    return (
      <Button variant="link" size="sm" className="px-0 text-xs" onClick={look} disabled={busy}>
        Remove disconnected sync bindings…
      </Button>
    );
  }
  if (orphans.length === 0) {
    return <p className="text-xs text-muted-foreground">No disconnected sync bindings.</p>;
  }
  return (
    <fieldset
      className="grid gap-1 rounded-sp-btn border p-2 text-xs"
      aria-label="Disconnected sync bindings"
    >
      <p>
        These bindings belong to collections that no longer exist here. Removing them deletes the
        binding, merge base and stored credentials on this device. The bucket is not changed.
      </p>
      <ul className="grid gap-0.5">
        {orphans.map((b) => (
          <li key={b.collectionId}>
            {b.bucket}/{b.prefix} ({b.collectionId})
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button size="sm" variant="destructive" onClick={remove} disabled={busy}>
          {`Remove ${orphans.length} binding${orphans.length === 1 ? '' : 's'}`}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOrphans(null)} disabled={busy}>
          Keep
        </Button>
      </div>
    </fieldset>
  );
}
