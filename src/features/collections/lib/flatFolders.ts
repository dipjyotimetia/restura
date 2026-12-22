import type { CollectionItem } from '@/types';

export interface FolderEntry {
  id: string;
  name: string;
  depth: number;
}

/** Every folder in a collection, in tree order, for "move / save to" lists. */
export function flatFolders(items: CollectionItem[], depth = 0): FolderEntry[] {
  return items.flatMap((i) =>
    i.type === 'folder'
      ? [{ id: i.id, name: i.name, depth }, ...flatFolders(i.items ?? [], depth + 1)]
      : []
  );
}
