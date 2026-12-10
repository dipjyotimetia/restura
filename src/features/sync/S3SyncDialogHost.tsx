import type { ComponentProps } from 'react';
import { LazyDialogFallback, lazyComponent } from '@/lib/shared/lazyComponent';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';
import type { S3SyncDialog as S3SyncDialogComponent } from './S3SyncDialog';
import { useCollectionSyncEnabled } from './useCollectionSyncEnabled';

// The dialog pulls in the sync service and its S3 stack: loaded when it opens,
// and the notice (with the sync database) only when there is one to show, so
// the entry chunk only carries this host.
const S3SyncDialog = lazyComponent<ComponentProps<typeof S3SyncDialogComponent>>(
  () => import('./S3SyncDialog').then((m) => ({ default: m.S3SyncDialog })),
  <LazyDialogFallback />
);
const BlankedSecretsNotice = lazyComponent<object>(() =>
  import('./BlankedSecretsNotice').then((m) => ({ default: m.BlankedSecretsNotice }))
);

/**
 * Mounted once (collections sidebar). Opened from a collection's menu
 * ("Sync to bucket…") or the panel menu ("Pull a collection from a bucket…").
 * Renders nothing unless bucket sync is enabled in settings AND by the flag.
 */
export function S3SyncDialogHost() {
  const enabled = useCollectionSyncEnabled();
  const target = useSyncStore((s) => s.dialog);
  const openDialog = useSyncStore((s) => s.openDialog);
  const hasNotice = useSyncStore((s) =>
    Object.values(s.blankedSecrets).some((list) => list.length > 0)
  );
  const collection = useCollectionStore((s) =>
    target?.mode === 'collection'
      ? s.collections.find((c) => c.id === target.collectionId)
      : undefined
  );
  // Bindings are hydrated at app level (SyncBootstrap); deleting a collection
  // unbinds it from the delete flow (deleteCollection.ts), after its undo window.
  if (!enabled) return null;
  const notice = hasNotice ? <BlankedSecretsNotice /> : null;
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
