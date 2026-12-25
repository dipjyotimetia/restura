/** Which conflict dialog is on screen. Closing one is no answer: the question stays open. */
import { useFileCollectionStore } from '../useFileCollectionStore';
import type { ConflictState } from './conflictState';

function setHidden(isMeant: (conflict: ConflictState) => boolean, hidden: boolean): void {
  useFileCollectionStore.setState(({ conflicts }) => ({
    conflicts: conflicts.map((c) => (isMeant(c) ? { ...c, hidden } : c)),
  }));
}

/** Only this one: an answer can have raised another question, which is to be asked. */
export function hideConflict(conflict: ConflictState): void {
  setHidden((c) => c === conflict, true);
}

export function showConflicts(collectionId: string): void {
  setHidden((c) => c.collectionId === collectionId, false);
}

/** The first conflict nobody put off. */
export function useConflictOnScreen(): ConflictState | null {
  return useFileCollectionStore(({ conflicts }) => conflicts.find((c) => !c.hidden) ?? null);
}
