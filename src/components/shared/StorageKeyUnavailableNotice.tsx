import { type ReactElement, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { isStorageKeyUnavailable, STORAGE_KEY_UNAVAILABLE_EVENT } from '@/lib/shared/dexie-storage';
import {
  getQuarantinedStores,
  hasPeerChanged,
  isDbClosed,
  STORAGE_DB_CLOSED_EVENT,
  STORAGE_PEER_CHANGED_EVENT,
  STORAGE_QUARANTINE_EVENT,
} from '@/lib/shared/persistence/storageEvents';

const reload = { label: 'Reload', onClick: () => window.location.reload() };

/**
 * Non-blocking toasts for the other persistence failures that used to be
 * console-only: an undecryptable row reset to defaults (original kept as a
 * backup), another tab overwriting this tab's data, and a closed database.
 * Signals are latched because stores hydrate before this component mounts.
 */
function usePersistenceToasts(): void {
  useEffect(() => {
    const quarantine = () =>
      toast.error('Some saved data could not be decrypted and was reset', {
        id: 'storage-quarantine',
        duration: Infinity,
        description: `Affected: ${getQuarantinedStores().join(', ')}. The original encrypted data was kept as a backup in the local database.`,
      });
    const peer = () =>
      toast.warning('Your data was changed in another window', {
        id: 'storage-peer-changed',
        duration: Infinity,
        description:
          'Changes made in this window are not being saved so they cannot overwrite the newer data. Reload to continue.',
        action: reload,
      });
    const closed = () =>
      toast.error('Restura was updated in another window', {
        id: 'storage-db-closed',
        duration: Infinity,
        description:
          'The local database was closed, so changes here cannot be saved. Reload to continue.',
        action: reload,
      });
    window.addEventListener(STORAGE_QUARANTINE_EVENT, quarantine);
    window.addEventListener(STORAGE_PEER_CHANGED_EVENT, peer);
    window.addEventListener(STORAGE_DB_CLOSED_EVENT, closed);
    if (getQuarantinedStores().length > 0) quarantine();
    if (hasPeerChanged()) peer();
    if (isDbClosed()) closed();
    return () => {
      window.removeEventListener(STORAGE_QUARANTINE_EVENT, quarantine);
      window.removeEventListener(STORAGE_PEER_CHANGED_EVENT, peer);
      window.removeEventListener(STORAGE_DB_CLOSED_EVENT, closed);
    };
  }, []);
}

/**
 * Blocking notice for an unreadable encryption key. Storage fails closed (the
 * key is never replaced), so saved data cannot load and nothing new can be
 * saved: the user must know before they make changes that would be lost.
 * Deliberately not dismissible; the only way out is a reload once the
 * keychain is available again.
 */
export function StorageKeyUnavailableNotice(): ReactElement | null {
  const [unavailable, setUnavailable] = useState(isStorageKeyUnavailable);
  usePersistenceToasts();

  useEffect(() => {
    const handler = () => setUnavailable(true);
    window.addEventListener(STORAGE_KEY_UNAVAILABLE_EVENT, handler);
    // The event may have fired before this listener mounted.
    if (isStorageKeyUnavailable()) setUnavailable(true);
    return () => window.removeEventListener(STORAGE_KEY_UNAVAILABLE_EVENT, handler);
  }, []);

  if (!unavailable) return null;

  return (
    <AlertDialog open>
      <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle>Saved data is locked</AlertDialogTitle>
          <AlertDialogDescription>
            Restura found its encryption key but could not read it from the OS keychain, so your
            saved collections, environments and history cannot be loaded. Nothing has been deleted,
            but changes made now will not be saved. Unlock the keychain (or allow Restura to access
            it), then reload.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction onClick={() => window.location.reload()}>Reload</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
