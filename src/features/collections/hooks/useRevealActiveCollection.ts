import { type RefObject, useEffect, useEffectEvent, useRef } from 'react';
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
  const nextScroll = useRef(0);
  const reveal = (collectionId: string) => {
    const row = treeRef.current?.querySelector<HTMLElement>(
      `[data-item-type="collection"][data-item-id="${CSS.escape(collectionId)}"]`
    );
    if (!row) return;
    makeTabStop(row);
    // Rows off screen have an estimated height (content-visibility), so the first
    // scroll can miss: repeat it for the next frames, once real heights are known.
    cancelAnimationFrame(nextScroll.current);
    let frames = 4;
    const scroll = () => {
      row.scrollIntoView?.({ block: 'nearest' });
      if (--frames > 0) nextScroll.current = requestAnimationFrame(scroll);
    };
    scroll();
  };
  const revealActive = useEffectEvent(reveal);
  useEffect(() => {
    if (activeCollectionId) revealActive(activeCollectionId);
  }, [activeCollectionId]);
  useEffect(() => () => cancelAnimationFrame(nextScroll.current), []);
  // Asked for again (a link to it): it may have been scrolled away since.
  useRevealCollection(reveal);
}
