/**
 * Which file each collection item lives in, keyed by item id. The ids belong to
 * the app and the files to the folder: this map is what lets a save or a reload
 * tell that an unreadable `users.yml` is the open request "Users".
 */
import { isRecord } from '../object-keys';
import type { Collection, CollectionItem } from '../types';
import type { LayoutNode } from './layout';
import type { OpenCollection } from './schemas';

export type ItemFiles = Record<string, string>;

/** After a load: `files` maps the OpenCollection items that the reader returned. */
export function loadedItemFiles(
  items: readonly CollectionItem[],
  files: ReadonlyMap<object, string>
): ItemFiles {
  const out: ItemFiles = {};
  const walk = (level: readonly CollectionItem[]): void => {
    for (const item of level) {
      const { _oc } = item as { _oc?: object };
      const path = _oc && files.get(_oc);
      if (path) out[item.id] = path;
      if (item.items) walk(item.items);
    }
  };
  walk(items);
  return out;
}

/** Kept in the root document's extensions, not in files of their own. */
const IN_ROOT_DOCUMENT = new Set(['sse', 'mcp', 'kafka', 'mqtt', 'socketio']);

/** The items that are written to files of their own: `internalToOC` keeps their order. */
export function inFileItems(items: readonly CollectionItem[], atRoot: boolean): CollectionItem[] {
  return items.filter((item) =>
    item.type === 'request' && item.request
      ? !IN_ROOT_DOCUMENT.has(item.request.type)
      : item.type === 'folder' || !atRoot
  );
}

export interface PlacedItem {
  item: CollectionItem;
  node: LayoutNode;
}

/** After a save: pair each item with the file it was laid out to. */
export function placeItems(
  items: readonly CollectionItem[],
  nodes: readonly LayoutNode[],
  atRoot = true
): PlacedItem[] {
  const inFiles = inFileItems(items, atRoot);
  if (inFiles.length !== nodes.length) throw new Error('Could not tell which file each item is in');
  return inFiles.flatMap((item, index) => {
    const node = nodes[index] as LayoutNode;
    return [
      { item, node },
      ...(node.children ? placeItems(item.items ?? [], node.children, false) : []),
    ];
  });
}

/** Every item's name path (folder names, then its own). */
function namePaths(items: readonly CollectionItem[], parents: string[] = []): string[] {
  return items.flatMap((item) => {
    const path = [...parents, item.name];
    return [JSON.stringify(path), ...namePaths(item.items ?? [], path)];
  });
}

/** Name paths of the folders in OpenCollection items. */
function folderPaths(items: readonly unknown[], parents: string[] = []): string[] {
  return items.flatMap((item) => {
    const { info, items: children } = item as { info: { name: string }; items?: unknown[] };
    if (!Array.isArray(children)) return [];
    const path = [...parents, info.name];
    return [JSON.stringify(path), ...folderPaths(children, path)];
  });
}

const isStream = (entry: unknown): entry is { folderPath: unknown[]; info?: { name?: string } } =>
  isRecord(entry) && Array.isArray(entry.folderPath) && entry.folderPath.length > 0;

/**
 * SSE, MCP and broker items live in the root document under the names of their
 * folders. When a folder's own settings cannot be read its name is not known:
 * leave its items out rather than place them at the root of the collection.
 */
export function withoutStrandedStreams(oc: OpenCollection): OpenCollection {
  const known = new Set(folderPaths((oc.items ?? []) as unknown[]));
  const isPlaced = (entry: unknown) =>
    !isStream(entry) || known.has(JSON.stringify(entry.folderPath));
  const extensions = Object.entries(oc.extensions ?? {}).map(([key, value]) => [
    key,
    Array.isArray(value) ? value.filter(isPlaced) : value,
  ]);
  return { ...oc, extensions: Object.fromEntries(extensions) };
}

/**
 * Restura keeps some settings of a request (HTTP version, gRPC and GraphQL
 * schemas, auth options) in the root document, keyed by name path, and SSE, MCP
 * and broker items whole. What belongs to a file that could not be read is not
 * in the collection being saved, so it would be dropped: carry over the entries
 * that no readable item accounts for.
 */
export function keepUnreadableExtensions(
  next: OpenCollection,
  onDisk: OpenCollection,
  readable: readonly Pick<Collection, 'items'>[]
): OpenCollection {
  const known = new Set(readable.flatMap(({ items }) => namePaths(items)));
  const orphansIn = (entries: unknown[], kept: unknown[]): unknown[] => {
    const present = new Set(kept.map((entry) => JSON.stringify(entry)));
    return entries.filter((entry) => {
      const path = isStream(entry)
        ? [...entry.folderPath, entry.info?.name]
        : isRecord(entry) && entry.path;
      return (
        Array.isArray(path) &&
        path.length > 0 &&
        !known.has(JSON.stringify(path)) &&
        !present.has(JSON.stringify(entry))
      );
    });
  };
  const arrayOr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const extensions: Record<string, unknown> = { ...next.extensions };
  for (const [key, value] of Object.entries(onDisk.extensions ?? {})) {
    if (!key.startsWith('x-restura-')) continue;
    if (Array.isArray(value)) {
      const kept = arrayOr(extensions[key]);
      const orphans = orphansIn(value, kept);
      if (orphans.length > 0) extensions[key] = [...kept, ...orphans];
    } else if (isRecord(value)) {
      // `entries` in x-restura-auth, `requests` in the others.
      const list = 'entries' in value ? 'entries' : 'requests';
      const current = { ...(extensions[key] as Record<string, unknown> | undefined) };
      const kept = arrayOr(current[list]);
      const orphans = orphansIn(arrayOr(value[list]), kept);
      if (orphans.length === 0) continue;
      const used = Object.entries(value.schemas ?? {}).filter(([hash]) =>
        orphans.some((entry) => (entry as { schema?: unknown }).schema === hash)
      );
      const schemas = { ...Object.fromEntries(used), ...(current.schemas as object) };
      extensions[key] = {
        ...current,
        ...(Object.keys(schemas).length > 0 && { schemas }),
        [list]: [...kept, ...orphans],
      };
    }
  }
  return Object.keys(extensions).length > 0 ? { ...next, extensions } : next;
}
