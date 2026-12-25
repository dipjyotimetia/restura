import type { Collection, CollectionItem } from '@/types';

/** Requests and folders above which a collection starts closed. */
export const LARGE_COLLECTION_ITEMS = 200;

/** Rows a sidebar search draws; a letter can match thousands. */
export const SEARCH_ROW_LIMIT = 200;

export interface CollapseState {
  collapsedCollections: Set<string>;
  collapsedFolders: Set<string>;
  /** Every collection and folder id. */
  ids: string[];
}

function scan(items: readonly CollectionItem[], folders: string[]): number {
  let count = items.length;
  for (const item of items) {
    if (item.type !== 'folder') continue;
    folders.push(item.id);
    count += scan(item.items ?? [], folders);
  }
  return count;
}

/**
 * Which rows are closed: what the user chose for a row, else open in a small
 * collection. In a large one the folders start closed, and the collection too
 * when its own top level is that long. `large` remembers the verdict per
 * collection and is filled in here.
 */
export function collapseState(
  collections: readonly Collection[],
  open: Readonly<Record<string, boolean>>,
  large: Map<string, boolean>
): CollapseState {
  const collapsedCollections = new Set<string>();
  const collapsedFolders = new Set<string>();
  const ids: string[] = [];
  for (const { id, items } of collections) {
    const folders: string[] = [];
    const count = scan(items, folders);
    let isLarge = large.get(id);
    if (isLarge === undefined) {
      isLarge = count > LARGE_COLLECTION_ITEMS;
      large.set(id, isLarge);
    }
    if (!(open[id] ?? !(isLarge && items.length > LARGE_COLLECTION_ITEMS))) {
      collapsedCollections.add(id);
    }
    for (const folder of folders) if (!(open[folder] ?? !isLarge)) collapsedFolders.add(folder);
    ids.push(id, ...folders);
  }
  return { collapsedCollections, collapsedFolders, ids };
}

/** The first `limit` items in display order, and how many were left out. */
export function limitTree(
  collections: Collection[],
  limit: number
): { collections: Collection[]; hidden: number } {
  let left = limit;
  let hidden = 0;
  const take = (items: CollectionItem[]): CollectionItem[] => {
    const out: CollectionItem[] = [];
    for (const item of items) {
      if (left <= 0) {
        hidden += 1 + scan(item.items ?? [], []);
        continue;
      }
      left--;
      if (item.type !== 'folder' || !item.items) {
        out.push(item);
        continue;
      }
      const before = hidden;
      const children = take(item.items);
      out.push(hidden === before ? item : { ...item, items: children });
    }
    return out;
  };
  const shown = collections.flatMap((collection) => {
    if (left <= 0) {
      hidden += scan(collection.items, []);
      return [];
    }
    const before = hidden;
    const items = take(collection.items);
    return [hidden === before ? collection : { ...collection, items }];
  });
  return hidden === 0 ? { collections, hidden } : { collections: shown, hidden };
}
