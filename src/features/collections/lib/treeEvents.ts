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
