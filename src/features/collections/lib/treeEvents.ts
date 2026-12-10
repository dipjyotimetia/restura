import { type Dispatch, type SetStateAction, useEffect, useRef } from 'react';
import type { Collection, CollectionItem } from '@/types';

/** Window events the sidebar tree listens for (palette actions, header buttons). */
export const COLLAPSE_ALL_TREE_EVENT = 'restura:tree-collapse-all';
export const EXPAND_ALL_TREE_EVENT = 'restura:tree-expand-all';

export function collapseAllTree(): void {
  window.dispatchEvent(new Event(COLLAPSE_ALL_TREE_EVENT));
}

export function expandAllTree(): void {
  window.dispatchEvent(new Event(EXPAND_ALL_TREE_EVENT));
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
