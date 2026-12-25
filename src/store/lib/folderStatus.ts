/** What this window knows about a collection's folder: item files, unreadable files, held edits. */
import { unreadSettingsFile } from '@shared/collections/postman/auth-guard';
import type { ItemFiles } from '@shared/opencollection/item-files';
import {
  describeUnreadable,
  FOLDER_META,
  heldPaths,
  type UnreadableFile,
} from '@shared/opencollection/unreadable-files';
import { toast } from 'sonner';
import { z } from 'zod';
import type { Collection, CollectionItem } from '@/types';

export interface FolderStatus {
  itemFiles?: ItemFiles | undefined;
  unreadableFiles?: UnreadableFile[] | undefined;
  /**
   * Of the items in unreadable files: whether each was edited here since it was
   * last on disk. Kept over a restart. An id that is not in it is not known.
   */
  heldEdits?: Record<string, boolean> | undefined;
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
  heldEdits: z.record(z.string(), z.boolean()).optional(),
});

/** The status in a stored row: kept so that a save after a restart spares the same files. */
export function readFolderStatus(row: unknown): FolderStatus {
  const parsed = FolderStatusSchema.safeParse(row);
  if (!parsed.success) return {};
  const { itemFiles, unreadableFiles, heldEdits } = parsed.data;
  return {
    ...(itemFiles && { itemFiles }),
    ...(unreadableFiles?.length && { unreadableFiles, heldEdits }),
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

interface Baseline {
  /** The store never mutates an item in place. */
  item: CollectionItem;
  /** False: a version from before a restart, which may hold edits that no file has. */
  onDisk: boolean;
}

/** Per collection, what an edit is measured against. An item that is not in it was edited. */
const baselines = new Map<string, Map<string, Baseline>>();

/** Some store updates copy untouched items, so another object can still be the same item. */
function isSameItem(a: CollectionItem, b: CollectionItem): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function itemsById({ items }: Pick<Collection, 'items'>): Map<string, CollectionItem> {
  const byId = new Map<string, CollectionItem>();
  const add = (level: readonly CollectionItem[]): void => {
    for (const item of level) {
      byId.set(item.id, item);
      if (item.items) add(item.items);
    }
  };
  add(items);
  return byId;
}

function allOnDisk(collection: Collection): Map<string, Baseline> {
  return new Map(
    [...itemsById(collection)].map(([id, item]) => [id, { item, onDisk: true }] as const)
  );
}

/** After a load: all of it is on disk, except what the app keeps from an unreadable file. */
export function noteLoadedItems(
  collection: Collection | undefined,
  { itemFiles = {}, unreadableFiles = [] }: FolderStatus = {}
): void {
  if (!collection) return;
  const before = baselines.get(collection.id);
  const after = allOnDisk(collection);
  const isHeld = heldPaths(unreadableFiles.map(({ path }) => path));
  for (const id of after.keys()) {
    if (!before || !isHeld(itemFiles[id] ?? '')) continue;
    const baseline = before.get(id);
    if (baseline) after.set(id, baseline);
    else after.delete(id);
  }
  baselines.set(collection.id, after);
}

/** After a restart: the app's own copy, and what the last session knew about its held items. */
export function noteRestoredItems(collection: Collection, { heldEdits = {} }: FolderStatus): void {
  const restored = new Map<string, Baseline>();
  for (const [id, item] of itemsById(collection)) {
    if (heldEdits[id] !== true) restored.set(id, { item, onDisk: heldEdits[id] === false });
  }
  baselines.set(collection.id, restored);
}

/**
 * After a save that held `heldItems` back: those with edits that are not on
 * disk, or that may have some. Everything else counts as saved from now on.
 */
export function noteSavedItems(saved: Collection, heldItems: readonly string[]): CollectionItem[] {
  const items = itemsById(saved);
  const before = baselines.get(saved.id);
  const after = allOnDisk(saved);
  const notSaved: CollectionItem[] = [];
  for (const heldId of heldItems) {
    const held = items.get(heldId);
    if (!held) continue;
    const previous = before?.get(heldId);
    if (!previous?.onDisk || !isSameItem(held, previous.item)) notSaved.push(held);
    // A folder is held with all that is in it.
    for (const [id, item] of itemsById({ items: [held] })) {
      const baseline = before ? before.get(id) : { item, onDisk: false };
      if (baseline) after.set(id, baseline);
      else after.delete(id);
    }
  }
  baselines.set(saved.id, after);
  return notSaved;
}

/** `heldEdits` for the collection as it is now. */
export function findHeldEdits(
  collection: Collection,
  { itemFiles = {}, unreadableFiles = [], heldEdits }: FolderStatus
): Record<string, boolean> | undefined {
  if (unreadableFiles.length === 0) return undefined;
  const before = baselines.get(collection.id);
  if (!before) return heldEdits;
  const isHeld = heldPaths(unreadableFiles.map(({ path }) => path));
  const found: Record<string, boolean> = {};
  for (const [id, item] of itemsById(collection)) {
    if (!isHeld(itemFiles[id] ?? '')) continue;
    const baseline = before.get(id);
    if (!baseline || !isSameItem(item, baseline.item)) found[id] = true;
    else if (baseline.onDisk) found[id] = false;
  }
  return found;
}

/**
 * What a save tells main, so that it spares the files this window could not
 * show, also when they were fixed on disk since. Only when the user chose to
 * keep the local version is a request that was edited here written over its file.
 */
export function folderView(
  collection: Collection,
  status: FolderStatus | undefined,
  keepLocal = false
): { itemFiles: ItemFiles; unreadable: string[]; isOpen: boolean } {
  const { itemFiles = {}, unreadableFiles = [] } = status ?? {};
  const unreadable = new Set(unreadableFiles.map(({ path }) => path));
  if (keepLocal) {
    const edits = findHeldEdits(collection, status ?? {}) ?? {};
    const edited = Object.keys(edits).flatMap((id) => (edits[id] && itemFiles[id]) || []);
    for (const path of [...unreadable]) {
      const isHeld = heldPaths([path]);
      if (!edited.some(isHeld)) continue;
      unreadable.delete(path);
      // The edit was in a folder that was held as a whole: the other requests in it stay held.
      for (const file of Object.values(itemFiles)) {
        if (isHeld(file) && !file.endsWith(FOLDER_META) && !edited.includes(file)) {
          unreadable.add(file);
        }
      }
    }
  }
  return { itemFiles, unreadable: [...unreadable], isOpen: status !== undefined };
}

const isIn = (held: string, file: string | undefined): boolean => heldPaths([held])(file ?? '');

/** The file, or folder, of an edited item that was fixed on disk: the user has to choose a version. */
export function findFixedUnderEdit({
  itemFiles = {},
  unreadableFiles = [],
  heldEdits = {},
}: FolderStatus): string | undefined {
  return unreadableFiles.find(
    ({ path, kind }) =>
      kind === 'not-loaded' &&
      Object.entries(heldEdits).some(([id, edited]) => edited && isIn(path, itemFiles[id]))
  )?.path;
}

/** Files were fixed on disk that the window has not loaded, a folder's settings included. */
export function hasFixedFiles(collection: Collection, { unreadableFiles = [] }: FolderStatus) {
  if (unreadableFiles.some(({ kind }) => kind === 'not-loaded')) return true;
  const isBroken = heldPaths(unreadableFiles.map(({ path }) => path));
  return [...itemsById(collection).values()].some((item) => {
    const file = unreadSettingsFile(item);
    return file !== undefined && !isBroken(file);
  });
}

export function forgetItems(collectionId: string): void {
  baselines.delete(collectionId);
}

export function notifyHeldEdits(collectionId: string, items: readonly CollectionItem[]): void {
  toast.warning(`Not saved: ${items.map(({ name }) => `"${name}"`).join(', ')}`, {
    id: `held-edits:${collectionId}`,
    description:
      'Restura could not read the file on disk, or has not loaded it since it was fixed, so it ' +
      'left the file alone. Your changes stay in the app. Everything else was saved.',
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
