import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { JSON_SCHEMA, load, YAMLException } from 'js-yaml';
import type { OpenCollection } from '../schemas';
import {
  assertBoundedDocument,
  folderSchema,
  graphqlRequestSchema,
  grpcRequestSchema,
  httpRequestSchema,
  openCollectionSchema,
  websocketRequestSchema,
} from '../schemas';
import { parseOpenCollectionYAML, serializeOpenCollectionYAML } from '../serializer';

const ROOT_FILES = ['opencollection.yml', 'opencollection.yaml'];
const FOLDER_META = '_folder.yaml';

/**
 * Load a bundled OpenCollection YAML file from disk and validate it.
 *
 * **Caller MUST validate that `path` is in an allowed directory.** This
 * function does no path-traversal checking; that responsibility lives
 * with the IPC handler / file picker that produced the path. See
 * `electron/main/storage/file-operations.ts:isPathSafe` for the canonical check.
 */
export async function loadCollectionFromFile(path: string): Promise<OpenCollection> {
  const raw = await readFile(path, 'utf8');
  return parseOpenCollectionYAML(raw);
}

/**
 * Load a directory-layout OpenCollection from disk: reads `opencollection.yml`
 * (or `.yaml`) at `dir`, then walks subdirectories as folders and `*.yaml`
 * files as items. The result has `bundled: false`.
 *
 * **Caller MUST validate that `dir` is in an allowed directory.** Subdirectory
 * traversal during the walk is bounded by the on-disk layout (no symlink
 * resolution), but if `dir` itself is attacker-controlled, every path under
 * it becomes readable. See `electron/main/storage/file-operations.ts:isPathSafe`.
 */
export async function loadCollectionFromDir(dir: string): Promise<OpenCollection> {
  return (await loadCollectionDirectory(dir)).collection;
}

export interface LoadedCollectionDirectory {
  collection: OpenCollection;
  /** Relative files positively identified as OpenCollection-owned content. */
  managedFiles: string[];
}

export interface LoadCollectionDirectoryOptions {
  /**
   * Skip a request file (relative POSIX path) before it is read. Used by the
   * desktop folder-sync gate (ADR 0047) to keep cloud-drive conflict copies out
   * of the collection; with no predicate every file loads as before.
   */
  skipFile?: (relativePath: string) => boolean | Promise<boolean>;
}

export async function loadCollectionDirectory(
  dir: string,
  options: LoadCollectionDirectoryOptions = {}
): Promise<LoadedCollectionDirectory> {
  const rootPath = await findRootFile(dir);
  if (!rootPath) {
    throw new Error(`No opencollection.yml or opencollection.yaml in ${dir}`);
  }
  const rootRaw = await readFile(rootPath, 'utf8');
  const root = naming(basename(rootPath), () => parseOpenCollectionYAML(rootRaw));
  const managedFiles = [relative(dir, rootPath).split(sep).join('/')];
  const items = await readItems(dir, dir, managedFiles, basename(rootPath), options);
  const collection = { ...root, items, bundled: false };
  assertBoundedDocument(collection);
  const validation = openCollectionSchema.safeParse(collection);
  if (!validation.success) throw new Error('Invalid OpenCollection directory layout');
  return { collection, managedFiles };
}

/** Say which file could not be read: a collection may hold hundreds. */
function naming<T>(relativePath: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (!(error instanceof YAMLException)) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Could not read ${relativePath}: ${reason}`, { cause: error });
    }
    const line = error.mark ? ` (line ${error.mark.line + 1})` : '';
    throw new Error(`${relativePath} is not valid YAML${line}: ${error.reason}`, { cause: error });
  }
}

async function findRootFile(dir: string): Promise<string | null> {
  for (const candidate of ROOT_FILES) {
    const p = join(dir, candidate);
    try {
      const candidateStat = await lstat(p);
      if (candidateStat.isFile()) return p;
    } catch {
      // not present
    }
  }
  return null;
}

/**
 * `rootFile` is the collection document this load chose; it is skipped only at
 * the collection root. Everywhere else a file named like a root document is an
 * ordinary request file (older writers slugged a request named "OpenCollection"
 * to `opencollection.yaml`, which then vanished on reload).
 */
async function readItems(
  dir: string,
  rootDir: string,
  managedFiles: string[],
  rootFile?: string,
  options: LoadCollectionDirectoryOptions = {}
): Promise<unknown[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  // Track each item alongside the source filename so we can break sort ties
  // deterministically. `readdir` order varies across filesystems; pinning the
  // tie-break to alphabetical filename keeps CI output stable across OSes.
  const indexed: Array<{ item: unknown; sortName: string }> = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      const folder = await readFolder(fullPath, rootDir, managedFiles, options);
      if (folder) indexed.push({ item: folder, sortName: entry.name });
      continue;
    }

    if (!entry.isFile()) continue;
    if (entry.name === rootFile) continue;
    if (entry.name === FOLDER_META) continue;
    if (!entry.name.endsWith('.yaml') && !entry.name.endsWith('.yml')) continue;

    const relativePath = relative(rootDir, fullPath).split(sep).join('/');
    if (await options.skipFile?.(relativePath)) continue;
    const raw = await readFile(fullPath, 'utf8');
    const parsed = naming(relativePath, () => load(raw, { schema: JSON_SCHEMA }));
    if (!isOpenCollectionRequestItem(parsed)) continue;
    managedFiles.push(relativePath);
    indexed.push({ item: parsed, sortName: entry.name });
  }

  // Primary sort: info.seq ascending (missing → MAX_SAFE_INTEGER).
  // Secondary sort: filename ascending. Together this gives deterministic
  // output regardless of the underlying filesystem's readdir order.
  indexed.sort((a, b) => {
    const sa = (a.item as { info?: { seq?: number } })?.info?.seq ?? Number.MAX_SAFE_INTEGER;
    const sb = (b.item as { info?: { seq?: number } })?.info?.seq ?? Number.MAX_SAFE_INTEGER;
    if (sa !== sb) return sa - sb;
    return a.sortName.localeCompare(b.sortName);
  });

  return indexed.map((entry) => entry.item);
}

async function readFolder(
  dir: string,
  rootDir: string,
  managedFiles: string[],
  options: LoadCollectionDirectoryOptions = {}
): Promise<unknown | null> {
  const metaPath = join(dir, FOLDER_META);
  let meta: unknown = { info: { name: basename(dir) } };
  let hasMeta = false;
  try {
    const metaStat = await lstat(metaPath);
    if (!metaStat.isFile()) throw new Error('Folder metadata must be a regular file');
    const raw = await readFile(metaPath, 'utf8');
    const parsed = load(raw, { schema: JSON_SCHEMA });
    assertBoundedDocument(parsed);
    if (!folderSchema.safeParse(parsed).success) {
      throw new Error('Invalid OpenCollection folder metadata');
    }
    meta = parsed;
    managedFiles.push(relative(rootDir, metaPath).split(sep).join('/'));
    hasMeta = true;
  } catch {
    // _folder.yaml is missing or unusable; fall back to dir basename
  }
  const items = await readItems(dir, rootDir, managedFiles, undefined, options);
  if (!hasMeta && items.length === 0) return null;
  return { ...(meta as object), items };
}

function isOpenCollectionRequestItem(value: unknown): boolean {
  try {
    assertBoundedDocument(value);
  } catch {
    return false;
  }
  return [httpRequestSchema, grpcRequestSchema, graphqlRequestSchema, websocketRequestSchema].some(
    (schema) => schema.safeParse(value).success
  );
}

// Re-export for callers that need to write back later
export { serializeOpenCollectionYAML };
