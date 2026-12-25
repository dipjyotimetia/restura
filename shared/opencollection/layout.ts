/**
 * Pure (fs-free) OpenCollection layout serializer: the directory layout as a
 * map of relative POSIX paths to YAML text, and the bundled single-file form.
 * `node/fs-writer.ts` writes this map to disk; collection sync and share
 * links (ADR 0047) upload or encrypt it, so every channel emits byte-identical
 * files.
 */
import type { OpenCollection } from './schemas';
import { serializeOpenCollectionYAML } from './serializer';
import { assignSequence } from './sibling-order';
import type { SourceFile, SourceNode } from './source-files';

/** Root document name in the directory layout. */
export const LAYOUT_ROOT_FILE = 'opencollection.yml';

/**
 * Directory layout: `opencollection.yml` at the root, one directory per
 * folder (with `_folder.yaml`) and one `.yaml` file per request. Keys are
 * relative POSIX paths in emission order.
 */
export function collectionToLayoutFiles(oc: OpenCollection): Record<string, string> {
  return collectionToLayout(oc).files;
}

/** Where one item went: a request's file, or a folder's `_folder.yaml` and its children. */
export interface LayoutNode {
  path: string;
  /** The file it came from. */
  source?: SourceFile | undefined;
  children?: LayoutNode[];
}

export interface CollectionLayout {
  files: Record<string, string>;
  /** What each file holds. */
  documents: Record<string, Record<string, unknown>>;
  /** One node per item, in item order. */
  nodes: LayoutNode[];
}

export interface LayoutOptions {
  /** Paths that no item is given. */
  reserved?: Iterable<string>;
  /** The files the items came from (`sourceTree`): an item keeps its file until it is renamed. */
  sources?: readonly SourceNode[];
  /** `opencollection.yaml`, when the folder has that one. */
  rootFile?: string;
}

/** {@link collectionToLayoutFiles}, plus each item's path. */
export function collectionToLayout(
  oc: OpenCollection,
  { reserved = [], sources = [], rootFile = LAYOUT_ROOT_FILE }: LayoutOptions = {}
): CollectionLayout {
  const { items, ...rootRest } = oc;
  // Root file holds metadata + config; items live as nested files
  const root = (compact({ ...rootRest, bundled: false }) ?? {}) as Record<string, unknown>;
  const documents: CollectionLayout['documents'] = { [rootFile]: root };
  const taken = new Set([...reserved].map((path) => path.toLowerCase()));
  const nodes = layoutItems((items ?? []) as OcItem[], '', documents, taken, sources);
  const files = Object.fromEntries(
    Object.entries(documents).map(([path, document]) => [path, serializeDocument(document)])
  );
  return { files, documents, nodes };
}

export function serializeDocument(document: Record<string, unknown>): string {
  return serializeOpenCollectionYAML(document as OpenCollection);
}

/** Bundled single-file YAML (`bundled: true`). */
export function collectionToBundledYAML(oc: OpenCollection): string {
  const compacted = (compact(oc) ?? {}) as Record<string, unknown>;
  return serializeOpenCollectionYAML({ ...compacted, bundled: true } as OpenCollection);
}

type OcItem = Record<string, unknown> & { info: { name: string } };

function layoutItems(
  items: readonly OcItem[],
  prefix: string,
  documents: CollectionLayout['documents'],
  taken: ReadonlySet<string>,
  allSources: readonly SourceNode[]
): LayoutNode[] {
  const sources = allSources.length === items.length ? allSources : [];
  const names = nameItems(items, prefix, taken, sources);
  const inOrder = assignSequence(
    names.map((sortName, index) => {
      const file = sources[index]?.file;
      return { sortName, seq: file?.seq, onDisk: file !== undefined };
    })
  );
  return items.map((item, index): LayoutNode => {
    const name = names[index] as string;
    const source = sources[index];
    // Directory order is not sibling order: every item says where it stands. A
    // cached seq does not count: a moved item loses its bag but its siblings
    // keep theirs, and a stale value would otherwise re-sort the edited order.
    const info = { ...item.info, seq: inOrder[index] };
    if (isFolder(item)) {
      const path = `${prefix}${name}/_folder.yaml`;
      // `info` is always present, so every folder gets a `_folder.yaml` and
      // an empty folder still exists in the layout.
      documents[path] = compact({ info, request: item.request, docs: item.docs }) ?? {};
      const children = layoutItems(
        (item.items as OcItem[] | undefined) ?? [],
        `${prefix}${name}/`,
        documents,
        taken,
        source?.children ?? []
      );
      return { path, source: source?.file, children };
    }
    const path = `${prefix}${name}`;
    documents[path] = compact({ ...item, info }) ?? {};
    return { path, source: source?.file };
  });
}

const stemOf = (name: string): string => name.replace(/\.ya?ml$/i, '').toLowerCase();

/** The file name (a folder: directory name) of a source and the directory it is in. */
function splitSource({ path }: SourceFile, folder: boolean): { dir: string; name: string } {
  const own = folder ? path.slice(0, -'/_folder.yaml'.length) : path;
  const slash = own.lastIndexOf('/') + 1;
  return { dir: own.slice(0, slash), name: own.slice(slash) };
}

/** The file or directory name of each item in one directory. */
function nameItems(
  items: readonly OcItem[],
  prefix: string,
  taken: ReadonlySet<string>,
  sources: readonly SourceNode[]
): string[] {
  const names: Array<string | undefined> = items.map(() => undefined);
  // Without extension and case, so that two items never differ only in those.
  const used = new Set<string>();
  const usedExactly = new Set<string>();
  const isTaken = (name: string, folder: boolean) =>
    taken.has(`${prefix}${name}${folder ? '/_folder.yaml' : ''}`.toLowerCase());
  const claim = (index: number, name: string) => {
    names[index] = name;
    usedExactly.add(name);
    used.add(stemOf(name));
  };

  // First the items that stay where they are, so that nothing else takes their file.
  for (const staying of [true, false]) {
    for (const [index, item] of items.entries()) {
      const file = sources[index]?.file;
      if (names[index] !== undefined || !file || file.name !== item.info.name) continue;
      const { dir, name } = splitSource(file, isFolder(item));
      const isFree = staying ? dir === prefix && !usedExactly.has(name) : !used.has(stemOf(name));
      if (!isFree || isTaken(name, isFolder(item)) || !mayKeepName(`${prefix}${name}`)) continue;
      claim(index, name);
    }
  }
  return items.map((item, index) => {
    const kept = names[index];
    if (kept !== undefined) return kept;
    const folder = isFolder(item);
    const file = sources[index]?.file;
    const extension = folder ? '' : (/\.ya?ml$/i.exec(file?.path ?? '')?.[0] ?? '.yaml');
    const slug = uniqueSlug(
      item.info.name,
      (it) => used.has(it) || (!folder && it === ROOT_SLUG) || isTaken(`${it}${extension}`, folder)
    );
    claim(index, `${slug}${extension}`);
    return `${slug}${extension}`;
  });
}

/** Not where the reader looks for the root document, nor hidden at the top. */
function mayKeepName(path: string): boolean {
  return !path.startsWith('.') && stemOf(path) !== ROOT_SLUG;
}

/**
 * The request-file slug that would collide with a collection root document
 * (`opencollection.yaml`). The reader skips the root document, so a request
 * written there would silently vanish on reload.
 */
const ROOT_SLUG = 'opencollection';

function isFolder(item: OcItem): boolean {
  const { type } = item.info as { type?: string };
  return type === 'folder' || (!type && Array.isArray(item.items));
}

/**
 * File systems allow 255 bytes in a name; the rest is for `.yaml`, a `-12`
 * suffix and the writer's temporary name. The full name stays in the file.
 */
const MAX_SLUG_LENGTH = 240;

/**
 * Convert a human-readable name to a filesystem-safe slug.
 * Collisions ("User" and "User & Me" both → "user") are deduplicated
 * by the caller via {@link uniqueSlug}.
 */
function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      // NFKD splits accented characters into base letter + combining mark.
      .normalize('NFKD')
      // Strip combining diacritical marks (Unicode block U+0300–U+036F)
      // so e.g. "Café" → "cafe", "Müller" → "muller". The literal range
      // characters are present in the regex source for portability across
      // older minifiers that don't support `\u{...}` escapes.
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, MAX_SLUG_LENGTH)
      .replace(/^-+|-+$/g, '') || 'item'
  );
}

/** Names that Windows keeps for devices, whatever the extension: Git cannot check them out there. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;

/**
 * A slug that is not `taken`. If the base slug is, appends `-2`, `-3`, ... until
 * a free name is found.
 */
function uniqueSlug(name: string, taken: (slug: string) => boolean): string {
  const slug = slugify(name);
  const base = WINDOWS_DEVICE.test(slug) ? `${slug}-1` : slug;
  if (!taken(base)) return base;
  let n = 2;
  while (taken(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function compact<T>(obj: T): T | undefined {
  if (Array.isArray(obj)) {
    const out = obj.map((v) => compact(v)).filter((v) => v !== undefined);
    return (out.length === 0 ? undefined : out) as T;
  }
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      const c = compact(v);
      if (c !== undefined && !(Array.isArray(c) && c.length === 0)) {
        out[k] = c;
      }
    }
    return out as T;
  }
  return obj;
}
