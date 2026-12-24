/**
 * Requests whose file on disk turned unreadable (a conflict marker, a slip in a
 * hand edit). A reload keeps the last version the app read, in its place and
 * with its id, so its tab, auth and variables go on working.
 */
import { readKey } from '@shared/object-keys';
import type { ItemFiles } from '@shared/opencollection/item-files';
import { OC_STALE_KEY, staleFolderBag } from '@shared/opencollection/stale-bag';
import { heldPaths, type UnreadableFile } from '@shared/opencollection/unreadable-files';
import type { Collection, CollectionItem } from '@/types';
import { reconcileCollectionIds } from './reconcileCollectionIds';

export interface ReloadedFiles {
  /** Files of the open collection, by item id. */
  previous: ItemFiles;
  /** Files of the collection from disk, by the ids it was loaded with. */
  loaded: ItemFiles;
  unreadable: readonly UnreadableFile[];
}

interface HeldItem {
  item: CollectionItem;
  ancestors: CollectionItem[];
  index: number;
}

function walk(items: readonly CollectionItem[], visit: (item: CollectionItem) => void): void {
  for (const item of items) {
    visit(item);
    if (item.items) walk(item.items, visit);
  }
}

/** The tree without `left`; untouched items keep their identity. */
function withoutItems(
  items: readonly CollectionItem[],
  left: ReadonlySet<CollectionItem>
): CollectionItem[] {
  return items
    .filter((item) => !left.has(item))
    .map((item) => (item.items ? { ...item, items: withoutItems(item.items, left) } : item));
}

/** The outermost items that only the app can show: a request, or a folder with all it holds. */
function findHeld(
  items: readonly CollectionItem[],
  isHeld: (item: CollectionItem) => boolean,
  ancestors: CollectionItem[] = []
): HeldItem[] {
  return items.flatMap((item, index) =>
    isHeld(item)
      ? [{ item, ancestors, index }]
      : findHeld(item.items ?? [], isHeld, [...ancestors, item])
  );
}

/** The cached OpenCollection copy of a folder no longer says what is in it. */
function markChanged(folder: CollectionItem): void {
  Object.assign(folder, { _oc: staleFolderBag(readKey(folder, '_oc')), [OC_STALE_KEY]: true });
}

function insertHeld(fromDisk: Collection, held: readonly HeldItem[]): void {
  const folders = new Map<string, CollectionItem>();
  walk(fromDisk.items, (item) => {
    if (item.items) folders.set(item.id, item);
  });
  for (const { item, ancestors, index } of held) {
    let siblings = fromDisk.items;
    for (const ancestor of ancestors) {
      let folder = folders.get(ancestor.id);
      if (!folder) {
        // Nothing else is in it, and it has no settings file of its own.
        folder = { ...ancestor, items: [] };
        folders.set(ancestor.id, folder);
        siblings.push(folder);
      }
      markChanged(folder);
      siblings = folder.items as CollectionItem[];
    }
    siblings.splice(index, 0, item);
  }
}

/**
 * Bring a collection just loaded from disk in line with the open one: stable
 * ids, plus the items that only the app can still show. Returns its files.
 */
export function reconcileWithHeldItems(
  open: Collection,
  fromDisk: Collection,
  { previous, loaded, unreadable }: ReloadedFiles
): ItemFiles {
  // By object: reconciling gives the loaded items other ids.
  const pathOf = new Map<CollectionItem, string>();
  const byPath = new Map<string, CollectionItem>();
  walk(fromDisk.items, (item) => {
    const path = loaded[item.id];
    if (path === undefined) return;
    pathOf.set(item, path);
    byPath.set(path, item);
  });
  const isHeldPath = heldPaths(unreadable.map((file) => file.path));
  const held = findHeld(open.items, (item) => {
    const path = previous[item.id];
    if (path === undefined || !isHeldPath(path)) return false;
    return item.type === 'folder' || !byPath.has(path);
  });

  const known = new Set(Object.values(previous));
  const replaced = new Set<CollectionItem>();
  const kept = held.map((entry): HeldItem => {
    const onDisk = byPath.get(previous[entry.item.id] ?? '');
    if (!onDisk) return entry;
    replaced.add(onDisk);
    const { items: before = [] } = entry.item;
    const added = (onDisk.items ?? []).filter((item) => {
      const path = pathOf.get(item);
      // An SSE, MCP or broker item has no file of its own.
      return path ? !known.has(path) : !before.some(({ name }) => name === item.name);
    });
    if (added.length === 0) return entry;
    const folder = { ...entry.item, items: [...before, ...added] };
    markChanged(folder);
    return { ...entry, item: folder };
  });
  const without = withoutItems(open.items, new Set(held.map(({ item }) => item)));
  if (replaced.size > 0) dropItems(fromDisk, replaced);
  reconcileCollectionIds({ ...open, items: without }, fromDisk);
  followFiles(open, fromDisk, previous, pathOf);
  insertHeld(fromDisk, kept);

  const files: ItemFiles = {};
  walk(fromDisk.items, (item) => {
    const path = pathOf.get(item) ?? previous[item.id];
    if (path !== undefined) files[item.id] = path;
  });
  return files;
}

/**
 * Names place an item; a file proves it. A request kept from an unreadable file
 * can be back in another folder than the app showed it in: it is still that file.
 */
function followFiles(
  open: Collection,
  fromDisk: Collection,
  previous: ItemFiles,
  pathOf: ReadonlyMap<CollectionItem, string>
): void {
  const placed = new Set<string>();
  walk(fromDisk.items, (item) => placed.add(item.id));
  const lost = new Map<string, CollectionItem>();
  const openIds = new Set<string>();
  walk(open.items, (item) => {
    openIds.add(item.id);
    const path = previous[item.id];
    if (path !== undefined && item.request && !placed.has(item.id)) lost.set(path, item);
  });
  walk(fromDisk.items, (item) => {
    const match = lost.get(pathOf.get(item) ?? '');
    if (!match?.request || !item.request || openIds.has(item.id)) return;
    item.id = match.id;
    item.request.id = match.request.id;
  });
}

function dropItems(target: { items?: CollectionItem[] }, left: ReadonlySet<CollectionItem>): void {
  if (!target.items) return;
  target.items = target.items.filter((item) => !left.has(item));
  for (const item of target.items) dropItems(item, left);
}
