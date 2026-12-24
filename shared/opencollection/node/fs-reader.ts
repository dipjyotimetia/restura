import type { Dirent } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { JSON_SCHEMA, load, type YAMLException } from 'js-yaml';
import type { z } from 'zod';
import { isRecord } from '../../object-keys';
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
import { describeUnreadable, FOLDER_META, type UnreadableFile } from '../unreadable-files';

export type { UnreadableFile };

export const ROOT_FILES = ['opencollection.yml', 'opencollection.yaml'];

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
  const { collection, unreadableFiles } = await loadCollectionDirectory(dir, { keepGoing: true });
  // Strict: a caller that cannot show a notice (the CLI) must not run without them.
  if (unreadableFiles.length > 0) {
    throw new Error(unreadableFiles.map(describeUnreadable).join('\n'));
  }
  return collection;
}

export interface LoadedCollectionDirectory {
  collection: OpenCollection;
  /** Relative files positively identified as OpenCollection-owned content. */
  managedFiles: string[];
  /** Files left out because they could not be read, in path order. */
  unreadableFiles: UnreadableFile[];
  /** Each item of `collection`, by identity, to its file (a folder: its `_folder.yaml`). */
  itemFiles: Map<object, string>;
}

export interface LoadCollectionDirectoryOptions {
  /**
   * Skip a request file (relative POSIX path) before it is read. Used by the
   * desktop folder-sync gate (ADR 0047) to keep cloud-drive conflict copies out
   * of the collection; with no predicate every file loads as before.
   */
  skipFile?: (relativePath: string) => boolean | Promise<boolean>;
  /** Report a file that is not valid YAML, or cannot be opened, instead of throwing. */
  keepGoing?: boolean;
  /** Files known to be requests: reported however little they still look like one. */
  knownFiles?: Iterable<string>;
}

/** One file stopped the load; `file` says which and why. */
export class UnreadableFileError extends Error {
  readonly file: UnreadableFile;

  constructor(file: UnreadableFile, message = describeUnreadable(file)) {
    super(message);
    this.file = file;
  }
}

interface Walk {
  rootDir: string;
  managedFiles: string[];
  unreadableFiles: UnreadableFile[];
  itemFiles: Map<object, string>;
  knownFiles: ReadonlySet<string>;
  options: LoadCollectionDirectoryOptions;
}

export async function loadCollectionDirectory(
  dir: string,
  options: LoadCollectionDirectoryOptions = {}
): Promise<LoadedCollectionDirectory> {
  const rootPath = await findRootFile(dir);
  if (!rootPath) {
    throw new Error(`No opencollection.yml or opencollection.yaml in ${dir}`);
  }
  const root = await readRoot(rootPath);
  const walk: Walk = {
    rootDir: dir,
    managedFiles: [toRelative(dir, rootPath)],
    unreadableFiles: [],
    itemFiles: new Map(),
    knownFiles: new Set(options.knownFiles),
    options,
  };
  const items = await readItems(dir, walk, basename(rootPath));
  const collection = { ...root, items, bundled: false };
  assertBoundedDocument(collection);
  const validation = openCollectionSchema.safeParse(collection);
  if (!validation.success) throw new Error('Invalid OpenCollection directory layout');
  const { managedFiles, unreadableFiles, itemFiles } = walk;
  unreadableFiles.sort((a, b) => a.path.localeCompare(b.path));
  return { collection, managedFiles, unreadableFiles, itemFiles };
}

const toRelative = (rootDir: string, target: string) =>
  relative(rootDir, target).split(sep).join('/');

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `EACCES: permission denied, open '/long/path'` without the path, which is said already. */
const ioReason = (error: unknown) => messageOf(error).replace(/, \w+ '.*'$/s, '');

const CONFLICT_MARKER = /^<{7}(?: |$)/m;

/** Parse YAML, saying which file, and which line of it, is wrong: a folder may hold hundreds. */
function parseYaml(path: string, raw: string): unknown {
  if (raw.trim() === '') {
    throw new UnreadableFileError({ path, kind: 'yaml', reason: 'the file is empty' });
  }
  // Not left to the parser: it complains about another line, or takes the marker for text.
  const marker = CONFLICT_MARKER.exec(raw);
  if (marker) {
    const line = raw.slice(0, marker.index).split('\n').length;
    const reason = 'it still has Git conflict markers (<<<<<<<)';
    throw new UnreadableFileError({ path, line, kind: 'yaml', reason });
  }
  try {
    return load(raw, { schema: JSON_SCHEMA });
  } catch (error) {
    // `message` would quote the file.
    const { mark, reason = messageOf(error) } = error as YAMLException;
    throw new UnreadableFileError({ path, line: mark && mark.line + 1, kind: 'yaml', reason });
  }
}

/** Without its root document a folder is no collection: this always throws. */
async function readRoot(rootPath: string): Promise<OpenCollection> {
  const path = basename(rootPath);
  let raw: string;
  try {
    raw = await readFile(rootPath, 'utf8');
  } catch (error) {
    throw new UnreadableFileError({ path, kind: 'io', reason: ioReason(error) });
  }
  try {
    parseYaml(path, raw);
  } catch (error) {
    const { file } = error as UnreadableFileError;
    const line = file.line ? ` (line ${file.line})` : '';
    throw new UnreadableFileError(
      file,
      `Could not read ${path}: Invalid YAML${line}: ${file.reason}`
    );
  }
  try {
    return parseOpenCollectionYAML(raw);
  } catch (error) {
    const reason = messageOf(error);
    throw new UnreadableFileError(
      { path, kind: 'schema', reason },
      `Could not read ${path}: ${reason}`
    );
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
async function readItems(dir: string, walk: Walk, rootFile?: string): Promise<unknown[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    const path = toRelative(walk.rootDir, dir);
    // '' is the collection folder itself.
    if (!path) throw error;
    report(walk, new UnreadableFileError({ path, kind: 'io', reason: ioReason(error) }));
    return [];
  }
  // Track each item alongside the source filename so we can break sort ties
  // deterministically. `readdir` order varies across filesystems; pinning the
  // tie-break to alphabetical filename keeps CI output stable across OSes.
  const indexed: Array<{ item: unknown; sortName: string }> = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      const folder = await readFolder(fullPath, walk);
      if (folder) indexed.push({ item: folder, sortName: entry.name });
      continue;
    }

    if (!entry.isFile()) continue;
    if (entry.name === rootFile) continue;
    if (entry.name === FOLDER_META) continue;
    if (!entry.name.endsWith('.yaml') && !entry.name.endsWith('.yml')) continue;

    const relativePath = toRelative(walk.rootDir, fullPath);
    if (await walk.options.skipFile?.(relativePath)) continue;
    const item = await readRequest(fullPath, relativePath, walk);
    if (!item) continue;
    walk.managedFiles.push(relativePath);
    walk.itemFiles.set(item, relativePath);
    indexed.push({ item, sortName: entry.name });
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

function report(walk: Walk, error: unknown): void {
  if (!(error instanceof UnreadableFileError) || !walk.options.keepGoing) throw error;
  walk.unreadableFiles.push(error.file);
}

async function readRequest(
  fullPath: string,
  path: string,
  walk: Walk
): Promise<object | undefined> {
  try {
    const raw = await readFile(fullPath, 'utf8').catch((error: unknown) => {
      throw new UnreadableFileError({ path, kind: 'io', reason: ioReason(error) });
    });
    const parsed = parseYaml(path, raw);
    const problem = requestProblem(parsed);
    if (problem === undefined) return parsed as object;
    // Any other YAML in the folder (a workflow, an API spec) is not Restura's.
    if (looksLikeRequest(parsed) || walk.knownFiles.has(path)) {
      walk.unreadableFiles.push({ path, kind: 'schema', reason: problem });
    }
  } catch (error) {
    report(walk, error);
  }
  return undefined;
}

async function readFolder(dir: string, walk: Walk): Promise<object | null> {
  const metaPath = join(dir, FOLDER_META);
  const path = toRelative(walk.rootDir, metaPath);
  let meta: object = { info: { name: basename(dir) } };
  let hasMeta = false;
  try {
    meta = await readFolderMeta(metaPath, path);
    walk.managedFiles.push(path);
    hasMeta = true;
  } catch (error) {
    // Missing is fine: the folder is then named after its directory.
    if (error instanceof UnreadableFileError) walk.unreadableFiles.push(error.file);
  }
  const items = await readItems(dir, walk);
  if (!hasMeta && items.length === 0) return null;
  const folder = { ...meta, items };
  walk.itemFiles.set(folder, path);
  return folder;
}

async function readFolderMeta(metaPath: string, path: string): Promise<object> {
  const stat = await lstat(metaPath);
  if (!stat.isFile()) {
    throw new UnreadableFileError({ path, kind: 'io', reason: 'it is not a regular file' });
  }
  const raw = await readFile(metaPath, 'utf8').catch((error: unknown) => {
    throw new UnreadableFileError({ path, kind: 'io', reason: ioReason(error) });
  });
  const parsed = parseYaml(path, raw);
  const reason = problemWith(folderSchema, parsed);
  if (reason !== undefined) throw new UnreadableFileError({ path, kind: 'schema', reason });
  return parsed as object;
}

const REQUEST_SCHEMAS: Record<string, z.ZodType> = {
  http: httpRequestSchema,
  grpc: grpcRequestSchema,
  graphql: graphqlRequestSchema,
  websocket: websocketRequestSchema,
};

/** Why `value` does not match `schema` (field and cause, no values), or undefined when it does. */
function problemWith(schema: z.ZodType, value: unknown): string | undefined {
  try {
    assertBoundedDocument(value);
  } catch (error) {
    return messageOf(error);
  }
  const issue = schema.safeParse(value).error?.issues[0];
  if (!issue) return undefined;
  return issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message;
}

/** The protocol a document says it is for, by `info.type` or else by its protocol block. */
function requestKind(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const type = isRecord(value.info) ? value.info.type : undefined;
  const kinds = Object.keys(REQUEST_SCHEMAS);
  // Without `info`, a `url` tells a request from another tool's `http:` settings.
  const hasBlock = (block: unknown) => isRecord(block) && ('url' in block || isRecord(value.info));
  return kinds.find((kind) => kind === type) ?? kinds.find((kind) => hasBlock(value[kind]));
}

function looksLikeRequest(value: unknown): boolean {
  return requestKind(value) !== undefined;
}

/** Why a document is not one of the request kinds, or undefined for a request. */
function requestProblem(value: unknown): string | undefined {
  const schema = REQUEST_SCHEMAS[requestKind(value) ?? ''];
  return schema ? problemWith(schema, value) : 'info.type: it is not a request';
}

// Re-export for callers that need to write back later
export { serializeOpenCollectionYAML };
