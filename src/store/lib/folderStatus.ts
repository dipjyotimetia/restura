/** What this window knows about a collection's folder: item files, unreadable files, held edits. */
import type { ItemFiles } from '@shared/opencollection/item-files';
import { describeUnreadable, type UnreadableFile } from '@shared/opencollection/unreadable-files';
import { toast } from 'sonner';
import { z } from 'zod';
import type { Collection, CollectionItem } from '@/types';

export interface FolderStatus {
  itemFiles?: ItemFiles | undefined;
  unreadableFiles?: UnreadableFile[] | undefined;
}

const FolderStatusSchema = z.object({
  itemFiles: z.record(z.string(), z.string()).optional(),
  unreadableFiles: z
    .array(
      z.object({
        path: z.string(),
        line: z.number().optional(),
        reason: z.string(),
        kind: z.enum(['yaml', 'schema', 'io', 'not-loaded']),
      })
    )
    .optional(),
});

/** The status in a stored row: kept so that a save after a restart spares the same files. */
export function readFolderStatus(row: unknown): FolderStatus {
  const parsed = FolderStatusSchema.safeParse(row);
  if (!parsed.success) return {};
  const { itemFiles, unreadableFiles } = parsed.data;
  return {
    ...(itemFiles && { itemFiles }),
    ...(unreadableFiles?.length && { unreadableFiles }),
  };
}

/** Add what stopped a load or a save, keeping the files that were already listed. */
export function withUnreadable(
  before: readonly UnreadableFile[] = [],
  found: readonly UnreadableFile[]
): UnreadableFile[] {
  const paths = new Set(found.map(({ path }) => path));
  return [...before.filter(({ path }) => !paths.has(path)), ...found];
}

/** Items as they are in their files, per collection. The store never mutates an item in place. */
const onDisk = new Map<string, Map<string, CollectionItem>>();

/** Some store updates copy untouched items, so another object can still be the same item. */
function isSameItem(a: CollectionItem | undefined, b: CollectionItem | undefined): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function itemsById(collection: Collection): Map<string, CollectionItem> {
  const byId = new Map<string, CollectionItem>();
  const add = (items: readonly CollectionItem[]): void => {
    for (const item of items) {
      byId.set(item.id, item);
      if (item.items) add(item.items);
    }
  };
  add(collection.items);
  return byId;
}

export function noteLoadedItems(collection: Collection | undefined): void {
  if (collection) onDisk.set(collection.id, itemsById(collection));
}

/**
 * After a save that held `heldItems` back: the names of those edited since they
 * were last on disk. Everything else counts as saved from now on.
 */
export function noteSavedItems(saved: Collection, heldItems: readonly string[]): string[] {
  const items = itemsById(saved);
  const before = onDisk.get(saved.id);
  const edited: string[] = [];
  for (const id of heldItems) {
    const item = items.get(id);
    const previous = before?.get(id);
    if (item && !isSameItem(item, previous)) edited.push(item.name);
    if (previous) items.set(id, previous);
    else items.delete(id);
  }
  onDisk.set(saved.id, items);
  return edited;
}

/**
 * What a save tells main, so that it spares the files this window never showed,
 * and those fixed on disk whose request nobody touched here. A request that was
 * edited here is written like any other once its file can be read.
 */
export function folderView(
  collection: Collection,
  { itemFiles = {}, unreadableFiles = [] }: FolderStatus = {}
): { itemFiles: ItemFiles; unreadable: string[] } {
  const before = onDisk.get(collection.id);
  const unreadable = new Set(unreadableFiles.map(({ path }) => path));
  for (const [id, item] of itemsById(collection)) {
    const path = itemFiles[id];
    if (path && unreadable.has(path) && !isSameItem(item, before?.get(id))) unreadable.delete(path);
  }
  return { itemFiles, unreadable: [...unreadable] };
}

export function forgetItems(collectionId: string): void {
  onDisk.delete(collectionId);
}

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(', ');

export function notifyHeldEdits(collectionId: string, names: readonly string[]): void {
  toast.warning(`Not saved: ${quoted(names)}`, {
    id: `held-edits:${collectionId}`,
    description:
      'The file on disk cannot be read, so Restura left it alone. Your changes stay in the app. ' +
      'Everything else was saved.',
  });
}

/** Files that were fine, or not there, the last time. The sidebar keeps listing them all. */
export function notifyNewlyUnreadable(
  collection: Pick<Collection, 'id' | 'name'>,
  before: readonly UnreadableFile[] = [],
  now: readonly UnreadableFile[] = []
): void {
  const known = new Set(before.map(({ path }) => path));
  const fresh = now.filter(({ path }) => !known.has(path));
  const [first] = fresh;
  if (!first) return;
  const id = `unreadable-files:${collection.id}`;
  if (fresh.length === 1) {
    toast.warning(`A file in "${collection.name}" could not be read`, {
      id,
      description: `${describeUnreadable(first)}. Restura does not change the file.`,
    });
    return;
  }
  toast.warning(`${fresh.length} files in "${collection.name}" could not be read`, {
    id,
    description: 'The sidebar lists them and says why. Restura does not change them.',
  });
}
