/**
 * Pure (fs-free) reader for the OpenCollection directory layout held as a map
 * of relative POSIX paths to YAML text: the inverse of
 * `collectionToLayoutFiles` (shared/opencollection/layout.ts). Mirrors
 * `node/fs-reader.ts` (folder `_folder.yaml`, items ordered by `info.seq`,
 * filename tie-break) so a pulled bucket collection loads like a folder.
 */
import { JSON_SCHEMA, load } from 'js-yaml';
import { LAYOUT_ROOT_FILE } from '../opencollection/layout';
import type { OpenCollection } from '../opencollection/schemas';
import { parseOpenCollectionYAML } from '../opencollection/serializer';
import { ocToInternal } from '../opencollection/to-internal';
import type { Collection } from '../types';

const FOLDER_META = '_folder.yaml';

interface DirNode {
  name: string;
  meta?: Record<string, unknown>;
  files: Array<{ sortName: string; item: unknown }>;
  dirs: Map<string, DirNode>;
}

/** True for a safe relative layout path: no absolute, empty, `.` or `..` segment. */
export function isSafeLayoutPath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024) return false;
  if (path.includes('\\') || path.includes('\0')) return false;
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

export function layoutFilesToOpenCollection(files: Record<string, string>): OpenCollection {
  const rootRaw = files[LAYOUT_ROOT_FILE];
  if (rootRaw === undefined) throw new Error(`Synced collection has no ${LAYOUT_ROOT_FILE}`);
  const root = parseOpenCollectionYAML(rootRaw);
  const tree: DirNode = { name: '', files: [], dirs: new Map() };
  for (const [path, raw] of Object.entries(files)) {
    if (path === LAYOUT_ROOT_FILE) continue;
    if (!isSafeLayoutPath(path)) throw new Error('Synced collection has an unsafe path');
    if (!path.endsWith('.yaml') && !path.endsWith('.yml')) continue;
    const segments = path.split('/');
    const fileName = segments.pop() as string;
    let node = tree;
    for (const seg of segments) {
      let child = node.dirs.get(seg);
      if (!child) {
        child = { name: seg, files: [], dirs: new Map() };
        node.dirs.set(seg, child);
      }
      node = child;
    }
    const parsed = load(raw, { schema: JSON_SCHEMA });
    if (fileName === FOLDER_META && segments.length > 0) {
      if (parsed && typeof parsed === 'object') node.meta = parsed as Record<string, unknown>;
    } else if (parsed && typeof parsed === 'object') {
      node.files.push({ sortName: fileName, item: parsed });
    }
  }
  return { ...root, items: buildItems(tree) as OpenCollection['items'], bundled: false };
}

function buildItems(node: DirNode): unknown[] {
  const indexed = [...node.files];
  for (const [dirName, child] of node.dirs) {
    const items = buildItems(child);
    if (!child.meta && items.length === 0) continue;
    indexed.push({
      sortName: dirName,
      item: { ...(child.meta ?? { info: { name: dirName } }), items },
    });
  }
  const seq = (v: unknown) =>
    (v as { info?: { seq?: number } })?.info?.seq ?? Number.MAX_SAFE_INTEGER;
  indexed.sort((a, b) => seq(a.item) - seq(b.item) || a.sortName.localeCompare(b.sortName));
  return indexed.map((entry) => entry.item);
}

/** Layout files → internal Collection, keeping the local collection id. */
export function layoutFilesToCollection(
  files: Record<string, string>,
  collectionId: string
): Collection {
  const collection = ocToInternal(layoutFilesToOpenCollection(files)) as Collection;
  return { ...collection, id: collectionId };
}
