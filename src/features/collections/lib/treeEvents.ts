import { useEffect, useEffectEvent } from 'react';

/** Window events the sidebar tree listens for (palette actions, header buttons). */
export const COLLAPSE_ALL_TREE_EVENT = 'restura:tree-collapse-all';
export const EXPAND_ALL_TREE_EVENT = 'restura:tree-expand-all';
const REVEAL_COLLECTION_EVENT = 'restura:reveal-collection';

export function collapseAllTree(): void {
  window.dispatchEvent(new Event(COLLAPSE_ALL_TREE_EVENT));
}

export function expandAllTree(): void {
  window.dispatchEvent(new Event(EXPAND_ALL_TREE_EVENT));
}

/** Bring a collection into view: the sidebar opens, shows Collections and scrolls to it. */
export function revealCollection(collectionId: string): void {
  window.dispatchEvent(new CustomEvent(REVEAL_COLLECTION_EVENT, { detail: collectionId }));
}

export function useRevealCollection(onReveal: (collectionId: string) => void): void {
  const reveal = useEffectEvent(onReveal);
  useEffect(() => {
    const listener = (event: Event) => reveal((event as CustomEvent<string>).detail);
    window.addEventListener(REVEAL_COLLECTION_EVENT, listener);
    return () => window.removeEventListener(REVEAL_COLLECTION_EVENT, listener);
  }, []);
}
