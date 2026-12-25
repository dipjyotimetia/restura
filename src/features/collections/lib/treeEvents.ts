import { type Dispatch, type SetStateAction, useEffect, useEffectEvent, useRef } from 'react';
import type { Collection, CollectionItem } from '@/types';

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

/** Every folder id across the given collections, depth-first. */
export function allFolderIds(collections: readonly Collection[]): string[] {
  const ids: string[] = [];
  const stack: CollectionItem[] = collections.flatMap((c) => c.items ?? []);
  for (let it = stack.pop(); it; it = stack.pop()) {
    if (it.type === 'folder') {
      ids.push(it.id);
      stack.push(...(it.items ?? []));
    }
  }
  return ids;
}

type SetIds = Dispatch<SetStateAction<Set<string>>>;

/** Wires the collapse/expand-all events to the sidebar's session-local collapse sets. */
export function useCollapseAllTree(
  collections: readonly Collection[],
  setCollapsedCollections: SetIds,
  setCollapsedFolders: SetIds
): void {
  const collectionsRef = useRef(collections);
  collectionsRef.current = collections;
  useEffect(() => {
    const collapse = () => {
      const all = collectionsRef.current;
      setCollapsedCollections(new Set(all.map((c) => c.id)));
      setCollapsedFolders(new Set(allFolderIds(all)));
    };
    const expand = () => {
      setCollapsedCollections(new Set());
      setCollapsedFolders(new Set());
    };
    window.addEventListener(COLLAPSE_ALL_TREE_EVENT, collapse);
    window.addEventListener(EXPAND_ALL_TREE_EVENT, expand);
    return () => {
      window.removeEventListener(COLLAPSE_ALL_TREE_EVENT, collapse);
      window.removeEventListener(EXPAND_ALL_TREE_EVENT, expand);
    };
  }, [setCollapsedCollections, setCollapsedFolders]);
}
