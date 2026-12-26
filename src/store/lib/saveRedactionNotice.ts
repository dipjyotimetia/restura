import { toast } from 'sonner';
import type { ElectronAPI } from '../../../electron/types/electron-api';

type SaveRedactions = Awaited<
  ReturnType<ElectronAPI['collections']['saveToDirectory']>
>['redactions'];

function itemNameList(names: readonly string[]): string {
  const shown = names.slice(0, 3).map((n) => (n === '<collection>' ? 'the collection' : n));
  const hidden = names.length - shown.length;
  return hidden > 0 ? `${shown.join(', ')} and ${hidden} more` : shown.join(', ');
}

/** The file on disk differs from the app after this save: say where, naming items only. */
export function notifySaveRedactions(collectionId: string, redactions: SaveRedactions): void {
  if (!redactions) return;
  const { addressesBlankedIn, removedFromFile = [] } = redactions;
  const credentialsRemovedFrom = redactions.credentialsRemovedFrom.filter(
    (name) => !removedFromFile.includes(name)
  );
  const parts: string[] = [];
  if (addressesBlankedIn.length > 0) {
    parts.push(
      `A broker or registry address may hold credentials and was saved blank in ${itemNameList(addressesBlankedIn)}. Re-enter it after reloading, and use the password fields for credentials.`
    );
  }
  if (removedFromFile.length > 0) {
    parts.push(
      `The credential in the file of ${itemNameList(removedFromFile)} was removed: Restura writes none to disk. Use a {{variable}} for it.`
    );
  }
  if (credentialsRemovedFrom.length > 0) {
    parts.push(`Credentials were not written to disk for ${itemNameList(credentialsRemovedFrom)}.`);
  }
  if (parts.length === 0) return;
  // One toast per collection: a repeat save replaces it rather than stacking.
  toast.warning(parts.join(' '), { id: `collection-save-redactions:${collectionId}` });
}
