import { type RefObject, useEffect, useEffectEvent } from 'react';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRevealCollection } from '../lib/treeEvents';

/**
 * When the store's active collection changes (e.g. right after an import),
 * scroll its header row into view and give it the tree's tab stop, so the user
 * sees where the new collection landed. Focus is not moved (the import dialog
 * restores focus to its trigger).
 */
export function useRevealActiveCollection(
  treeRef: RefObject<HTMLElement | null>,
  makeTabStop: (row: HTMLElement) => void
): void {
  const activeCollectionId = useCollectionStore((s) => s.activeCollectionId);
  const reveal = (collectionId: string) => {
    const row = treeRef.current?.querySelector<HTMLElement>(
      `[data-item-type="collection"][data-item-id="${CSS.escape(collectionId)}"]`
    );
    if (!row) return;
    row.scrollIntoView?.({ block: 'nearest' });
    makeTabStop(row);
  };
  const revealActive = useEffectEvent(reveal);
  useEffect(() => {
    if (activeCollectionId) revealActive(activeCollectionId);
  }, [activeCollectionId]);
  // Asked for again (a link to it): it may have been scrolled away since.
  useRevealCollection(reveal);
}
