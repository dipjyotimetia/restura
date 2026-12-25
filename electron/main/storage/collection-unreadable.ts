/**
 * Planning a save of a folder collection: which item goes to which file, also
 * while some files cannot be read. Such a
 * file may hold the user's only copy of a request (an unfinished merge, a hand
 * edit), so a save never writes, replaces or removes it: what the app holds for
 * it stays in the app until the file is fixed.
 */

import * as path from 'node:path';
import { internalToOC } from '@shared/opencollection/from-internal';
import {
  type ItemFiles,
  keepUnreadableExtensions,
  loadedItemFiles,
  type PlacedItem,
  placeItems,
  withoutStrandedStreams,
} from '@shared/opencollection/item-files';
import {
  type CollectionLayout,
  collectionToLayout,
  LAYOUT_ROOT_FILE,
} from '@shared/opencollection/layout';
import {
  type LoadCollectionDirectoryOptions,
  type LoadedCollectionDirectory,
  loadCollectionDirectory,
  ROOT_FILES,
  type UnreadableFile,
  UnreadableFileError,
} from '@shared/opencollection/node/fs-reader';
import type { OpenCollection } from '@shared/opencollection/schemas';
import { itemFilesByName, sourceFiles, sourceTree } from '@shared/opencollection/source-files';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { FOLDER_META, heldPaths, reservedPath } from '@shared/opencollection/unreadable-files';
import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import type { Collection } from '@shared/types';
import { z } from 'zod';
import { contentOfSave, type SaveContent } from './collection-save-content';

const RelativePath = z.string().min(1).max(4096);

/** The manifest lists files with the separator of the system that wrote it. */
export const toPosix = (file: string): string => file.split(path.sep).join('/');

/** What the window knows about the folder: set by its last load or save. */
export const FolderViewSchema = z.object({
  itemFiles: z.record(z.string().max(256), RelativePath).default({}),
  /** Files it could not show, so it cannot mean to delete them. */
  unreadable: z.array(RelativePath).max(100_000).default([]),
  /** The collection was opened from this folder, or saved to it before. */
  isOpen: z.boolean().default(false),
});
export type FolderView = Omit<z.infer<typeof FolderViewSchema>, 'isOpen'> & { isOpen?: boolean };

export interface SavePlan {
  oc: OpenCollection;
  content: SaveContent;
  /** `managedFiles` without the files this save must not touch. */
  managedFiles: string[];
  /** Those files: still Restura's, so the manifest goes on listing them. */
  keptFiles: string[];
  itemFiles: ItemFiles;
  unreadableFiles: UnreadableFile[];
  /** Items not written because their file cannot be read. */
  heldItems: string[];
}

export interface DirectoryLoad {
  collection: Collection & { _filePath?: string };
  managedFiles: string[];
  /** `managedFiles`, and the known files that cannot be read now. */
  ownedFiles: string[];
  itemFiles: ItemFiles;
  unreadableFiles: UnreadableFile[];
}

export async function loadReadableFiles(
  directoryPath: string,
  options: LoadCollectionDirectoryOptions
): Promise<DirectoryLoad> {
  const knownFiles = [...(options.knownFiles ?? [])];
  const loaded = await loadCollectionDirectory(directoryPath, {
    ...options,
    knownFiles,
    keepGoing: true,
  });
  const isUnreadable = heldPaths(loaded.unreadableFiles.map((file) => file.path));
  const oc =
    loaded.unreadableFiles.length > 0
      ? withoutStrandedStreams(loaded.collection)
      : loaded.collection;
  const collection = ocToInternal(oc) as DirectoryLoad['collection'];
  collection._filePath = directoryPath;
  return {
    collection,
    managedFiles: loaded.managedFiles,
    ownedFiles: [...new Set([...loaded.managedFiles, ...knownFiles.filter(isUnreadable)])],
    itemFiles: loadedItemFiles(collection.items, loaded.itemFiles),
    unreadableFiles: loaded.unreadableFiles,
  };
}

/** For folder sync's merges: they compare whole folders, so every file must be readable. */
export async function loadEveryFile(
  directoryPath: string,
  options: LoadCollectionDirectoryOptions
): Promise<LoadedCollectionDirectory> {
  const loaded = await loadCollectionDirectory(directoryPath, options);
  const [first] = loaded.unreadableFiles;
  if (first) throw new UnreadableFileError(first);
  return loaded;
}

const NOTHING_ON_DISK = {
  collection: undefined,
  managedFiles: [] as string[],
  unreadableFiles: [],
  itemFiles: new Map(),
} satisfies Partial<LoadedCollectionDirectory>;

/** Where the window has each item from. Older versions of the app did not note it. */
function windowItemFiles(
  collection: Collection,
  { itemFiles, isOpen }: FolderView,
  onDisk: Pick<LoadedCollectionDirectory, 'itemFiles'> & { collection?: OpenCollection | undefined }
): ItemFiles {
  if (!isOpen || !onDisk.collection || Object.keys(itemFiles).length > 0) return itemFiles;
  const { items } = ocToInternal(onDisk.collection);
  return itemFilesByName(collection.items, items, loadedItemFiles(items, onDisk.itemFiles));
}

/** Plan a save of `withSecrets`, which are left out, over what the folder holds now. */
export async function planCollectionSave(
  withSecrets: Collection,
  directoryPath: string,
  recordedFiles: string[],
  view: FolderView,
  options: { hasRoot: boolean; load: LoadCollectionDirectoryOptions }
): Promise<SavePlan> {
  const collection = redactCollectionSecrets(withSecrets);
  const shown = Object.values(view.itemFiles);
  // Throws when the root document is the file that cannot be read.
  const onDisk = options.hasRoot
    ? await loadCollectionDirectory(directoryPath, {
        ...options.load,
        keepGoing: true,
        knownFiles: [...recordedFiles.map(toPosix), ...shown],
      })
    : NOTHING_ON_DISK;
  const windowFiles = windowItemFiles(collection, view, onDisk);
  const inWindow = Object.values(windowFiles);
  // The manifest does not know a file that was written by hand; the window does.
  const managedFiles = [
    ...new Set([
      ...recordedFiles.map(toPosix),
      ...onDisk.managedFiles.filter((file) =>
        ROOT_FILES.includes(file) ? recordedFiles.length === 0 : inWindow.includes(file)
      ),
    ]),
  ];
  const unreadable = new Set(onDisk.unreadableFiles.map((file) => file.path));
  // Fixed since the window last loaded the folder: readable, but it never saw the content.
  const isReadable = (path: string) =>
    onDisk.managedFiles.some((file) => file === path || file.startsWith(`${path}/`));
  const notLoaded = view.unreadable.filter(
    (path) => !unreadable.has(path) && !ROOT_FILES.includes(path) && isReadable(path)
  );
  const untouchable = [...unreadable, ...notLoaded];

  const toDocument = (source: Collection): OpenCollection => {
    const oc = internalToOC(source);
    if (!onDisk.collection || untouchable.length === 0) return oc;
    const readable = [collection, ocToInternal(onDisk.collection)];
    return keepUnreadableExtensions(oc, onDisk.collection, readable);
  };
  const oc = toDocument(collection);
  // Files that were added on disk, by a pull for one, are not this window's to replace.
  const unseen = onDisk.managedFiles.filter(
    (file) => inWindow.length > 0 && !inWindow.includes(file) && !isFolderOf(file, untouchable)
  );
  const layoutOptions = {
    reserved: [...untouchable.map(reservedPath), ...unseen],
    sources: sourceTree(
      collection.items,
      windowFiles,
      sourceFiles(onDisk.itemFiles, onDisk.managedFiles)
    ),
    rootFile: onDisk.managedFiles.find((file) => ROOT_FILES.includes(file)) ?? LAYOUT_ROOT_FILE,
  };
  const layout = collectionToLayout(oc, layoutOptions);
  // A pull can add a file, and list it, while the window holds edits: it means no deletion.
  const neverShown: string[] =
    inWindow.length === 0
      ? []
      : managedFiles.filter(
          (file) =>
            !ROOT_FILES.includes(file) &&
            !file.endsWith(FOLDER_META) &&
            !inWindow.includes(file) &&
            onDisk.managedFiles.includes(file) &&
            !untouchable.includes(file)
        );
  const held = holdBack(collection, layout, windowFiles, untouchable);
  const isHeld = heldPaths([...untouchable, ...held.files, ...neverShown]);
  const staysAlone = (file: string) =>
    isHeld(file) ||
    (!Object.hasOwn(layout.files, file) && isFolderOf(file, [...untouchable, ...neverShown]));
  return {
    oc,
    content: await contentOfSave({
      withSecrets: toDocument(withSecrets),
      directoryPath,
      layout,
      layoutOptions,
      placed: held.placed,
      onDisk: onDisk.collection && { collection: onDisk.collection },
    }),
    managedFiles: managedFiles.filter((file) => !staysAlone(file)),
    keptFiles: [...managedFiles.filter(staysAlone), ...inWindow.filter(heldPaths(untouchable))],
    itemFiles: held.itemFiles,
    unreadableFiles: [
      ...onDisk.unreadableFiles,
      ...notLoaded.map((path) => ({
        path,
        kind: 'not-loaded' as const,
        reason: 'it can be read again but is not loaded yet',
      })),
      ...neverShown.map((path) => ({
        path,
        kind: 'not-loaded' as const,
        reason: 'it was added on disk and is not loaded yet',
      })),
    ],
    heldItems: held.items,
  };
}

/** Take the items whose file is untouchable, folders with all they hold, out of `layout`. */
function holdBack(
  collection: Collection,
  layout: CollectionLayout,
  itemFiles: ItemFiles,
  untouchable: string[]
): { itemFiles: ItemFiles; items: string[]; files: string[]; placed: PlacedItem[] } {
  let placed: PlacedItem[] = [];
  try {
    placed = placeItems(collection.items, layout.nodes);
  } catch (error) {
    // Without a match an item cannot be held back; with nothing to hold it does not matter.
    if (untouchable.length > 0) throw error;
  }
  const isUntouchable = heldPaths(untouchable);
  const next: ItemFiles = {};
  const items: string[] = [];
  const files: string[] = [];
  const heldFolders: string[] = [];
  for (const { item, node } of placed) {
    const current = itemFiles[item.id];
    const inHeldFolder = heldFolders.some((folder) => node.path.startsWith(folder));
    if (!inHeldFolder && (current === undefined || !isUntouchable(current))) {
      next[item.id] = node.path;
      continue;
    }
    delete layout.files[node.path];
    if (!inHeldFolder) items.push(item.id);
    if (node.children) heldFolders.push(node.path.slice(0, -FOLDER_META.length));
    if (current !== undefined) {
      next[item.id] = current;
      // Also when it was moved into a held folder in the app: its file is all there is.
      files.push(current);
    }
  }
  return { itemFiles: next, items, files, placed };
}

/**
 * Whether `path` is the settings file of a folder that holds an untouchable
 * file. When the app renames or removes that folder the settings stay behind
 * too, so the held request does not lose the auth it inherits.
 */
function isFolderOf(path: string, untouchable: string[]): boolean {
  if (!path.endsWith(`/${FOLDER_META}`)) return false;
  const folder = path.slice(0, -FOLDER_META.length);
  return untouchable.some((held) => held.startsWith(folder));
}
