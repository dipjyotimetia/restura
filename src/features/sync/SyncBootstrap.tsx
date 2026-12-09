import { useEffect } from 'react';
import { useCollectionSyncEnabled } from './useCollectionSyncEnabled';

let hydrated = false;

/**
 * Mounted once at app level (App.tsx). When bucket sync is enabled, loads the
 * bindings and notices once per app start, so the menus, the unlock path and
 * Sync now work after a restart or a reload, whichever tab is open. The sync
 * service is loaded lazily, only when sync is on. Renders nothing.
 */
export function SyncBootstrap() {
  const enabled = useCollectionSyncEnabled();
  useEffect(() => {
    if (!enabled || hydrated) return;
    hydrated = true;
    import('./s3SyncService')
      .then(({ hydrateSyncBindings }) => hydrateSyncBindings())
      .catch(() => {
        hydrated = false;
      });
  }, [enabled]);
  return null;
}
