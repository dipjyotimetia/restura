/**
 * Pure (fs-free) OpenCollection layout serializer: the directory layout as a
 * map of relative POSIX paths to YAML text, and the bundled single-file form.
 * `node/fs-writer.ts` writes this map to disk; collection sync and share
 * links (ADR 0047) upload or encrypt it, so every channel emits byte-identical
 * files.
 */
import type { OpenCollection } from './schemas';
import { serializeOpenCollectionYAML } from './serializer';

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
  children?: LayoutNode[];
}

export interface CollectionLayout {
  files: Record<string, string>;
  /** One node per item, in item order. */
  nodes: LayoutNode[];
}

/** {@link collectionToLayoutFiles}, plus each item's path. No item is given a `reserved` path. */
export function collectionToLayout(
  oc: OpenCollection,
  reserved: Iterable<string> = []
): CollectionLayout {
  const { items, ...rootRest } = oc;
  // Root file holds metadata + config; items live as nested files
  const root = (compact({ ...rootRest, bundled: false }) ?? {}) as Record<string, unknown>;
  const files: Record<string, string> = {
    [LAYOUT_ROOT_FILE]: serializeOpenCollectionYAML(root as OpenCollection),
  };
  const taken = new Set([...reserved].map((path) => path.toLowerCase()));
  return { files, nodes: layoutItems((items ?? []) as unknown[], '', files, taken) };
}

/** Bundled single-file YAML (`bundled: true`). */
export function collectionToBundledYAML(oc: OpenCollection): string {
  const compacted = (compact(oc) ?? {}) as Record<string, unknown>;
  return serializeOpenCollectionYAML({ ...compacted, bundled: true } as OpenCollection);
}

function layoutItems(
  items: unknown[],
  prefix: string,
  files: Record<string, string>,
  taken: ReadonlySet<string>
): LayoutNode[] {
  const nodes: LayoutNode[] = [];
  // Track names already used in this directory so two items with similar
  // names ("User", "User !") don't both slug to the same filename and
  // silently overwrite each other.
  const usedSlugs = new Set<string>();

  for (const [index, it] of items.entries()) {
    const item = it as Record<string, unknown>;
    // Directory order is not sibling order: stamp every item's position so the
    // reader (which sorts by `info.seq`) restores it. The array position always
    // wins over a cached seq: a moved item loses its bag but its siblings keep
    // theirs, and a stale value would otherwise re-sort the edited order.
    const { name } = item.info as { name: string };
    const info: unknown = { ...(item.info as object), seq: index + 1 };
    if (isFolder(item)) {
      const slug = uniqueSlug(name, usedSlugs, (it) => taken.has(`${prefix}${it}/_folder.yaml`));
      const folderPrefix = `${prefix}${slug}/`;
      // `info` is always present, so every folder gets a `_folder.yaml` and
      // an empty folder still exists in the layout.
      const folderMeta = compact({ info, request: item.request, docs: item.docs });
      if (folderMeta && Object.keys(folderMeta as object).length > 0) {
        files[`${folderPrefix}_folder.yaml`] = serializeOpenCollectionYAML(
          folderMeta as OpenCollection
        );
      }
      const children = layoutItems((item.items as unknown[]) ?? [], folderPrefix, files, taken);
      nodes.push({ path: `${folderPrefix}_folder.yaml`, children });
    } else {
      const slug = uniqueSlug(
        name,
        usedSlugs,
        (it) => it === ROOT_SLUG || taken.has(`${prefix}${it}.yaml`)
      );
      const path = `${prefix}${slug}.yaml`;
      files[path] = serializeOpenCollectionYAML(compact({ ...item, info }) as OpenCollection);
      nodes.push({ path });
    }
  }
  return nodes;
}

/**
 * The request-file slug that would collide with a collection root document
 * (`opencollection.yaml`). The reader skips the root document, so a request
 * written there would silently vanish on reload.
 */
const ROOT_SLUG = 'opencollection';

function isFolder(item: Record<string, unknown>): boolean {
  const info = item.info as { type?: string } | undefined;
  return info?.type === 'folder' || (!info?.type && Array.isArray(item.items));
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

/**
 * Produce a slug guaranteed to be unique within `used` and outside
 * `reserved`. If the base slug is taken, appends `-2`, `-3`, ... until a free
 * name is found. Mutates `used` to reserve the chosen slug.
 */
function uniqueSlug(name: string, used: Set<string>, reserved: (slug: string) => boolean): string {
  const taken = (slug: string) => used.has(slug) || reserved(slug);
  const base = slugify(name);
  if (!taken(base)) {
    used.add(base);
    return base;
  }
  let n = 2;
  while (taken(`${base}-${n}`)) n++;
  const slug = `${base}-${n}`;
  used.add(slug);
  return slug;
}

function compact<T>(obj: T): T | undefined {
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
