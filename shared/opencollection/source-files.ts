/**
 * The files that a folder collection already has. A person may have named them
 * (`01-login.yaml`, Bruno's `Get Users.yml`), so an item stays in its file until
 * it is renamed in the app.
 */
import { unreadSettingsFile } from '../collections/postman/auth-guard';
import { isRecord } from '../object-keys';
import type { CollectionItem } from '../types';
import { type ItemFiles, inFileItems } from './item-files';

export interface SourceFile {
  /** Relative POSIX path. A folder: of its `_folder.yaml`, whether it has one or not. */
  path: string;
  /** The item's name in it. */
  name: string;
  seq?: number | undefined;
  /** What the file holds; a folder's without its `items`. Undefined: it has no file. */
  document?: Record<string, unknown> | undefined;
}

/** One node per item, in the order of the OpenCollection items they are laid out from. */
export interface SourceNode {
  file?: SourceFile | undefined;
  children: SourceNode[];
}

/** By path, from what the reader returned. `written` are the files that exist. */
export function sourceFiles(
  itemFiles: ReadonlyMap<object, string>,
  written: Iterable<string>
): Map<string, SourceFile> {
  const exists = new Set(written);
  const files = new Map<string, SourceFile>();
  for (const [item, path] of itemFiles) {
    const { items: _items, ...document } = item as Record<string, unknown>;
    const file = sourceFile(path, document);
    if (file) files.set(path, exists.has(path) ? file : { ...file, document: undefined });
  }
  return files;
}

export function sourceFile(path: string, document: unknown): SourceFile | undefined {
  if (!isRecord(document) || !isRecord(document.info)) return undefined;
  const { name, seq } = document.info;
  if (typeof name !== 'string') return undefined;
  return { path, name, seq: typeof seq === 'number' ? seq : undefined, document };
}

/**
 * Which file an item is in when nobody noted it (a window from before Restura
 * did): the one file under the same folder names that holds an item of its name.
 */
export function itemFilesByName(
  items: readonly CollectionItem[],
  onDisk: readonly CollectionItem[],
  diskFiles: ItemFiles
): ItemFiles {
  const found: ItemFiles = {};
  for (const item of items) {
    const isTwin = (other: CollectionItem) => other.name === item.name && other.type === item.type;
    const [match, ...others] = onDisk.filter(isTwin);
    if (!match || others.length > 0 || items.filter(isTwin).length > 1) continue;
    const file = diskFiles[match.id];
    if (file) found[item.id] = file;
    Object.assign(found, itemFilesByName(item.items ?? [], match.items ?? [], diskFiles));
  }
  return found;
}

/** Pair the app's items with the files they came from. */
export function sourceTree(
  items: readonly CollectionItem[],
  itemFiles: ItemFiles,
  files: ReadonlyMap<string, SourceFile>,
  atRoot = true
): SourceNode[] {
  const fileOf = (item: CollectionItem): SourceFile | undefined => {
    const file = files.get(itemFiles[item.id] ?? '');
    // The app calls a folder by its directory while its settings cannot be read.
    return file && unreadSettingsFile(item) ? { ...file, name: item.name } : file;
  };
  return inFileItems(items, atRoot).map((item) => ({
    file: fileOf(item),
    children: item.type === 'folder' ? sourceTree(item.items ?? [], itemFiles, files, false) : [],
  }));
}
