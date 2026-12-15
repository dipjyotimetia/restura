import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import type { Collection, CollectionItem } from '@shared/types';
import {
  analyseMigration,
  type MigrationExclusion,
  MigrationInputError,
  type MigrationInputErrorCode,
  type MigrationInputKind,
  type MigrationPreflightReport,
} from './migrationPreflight.js';
import { importPostmanFolder, loadPostmanFile, type PostmanLoadResult } from './postmanImport.js';

/**
 * Local input for `restura migration inspect`: a relative path inside the
 * working directory (the input root), read once through a pinned descriptor.
 * No share, URL, bucket or ordinary collection fallback is ever tried.
 */

const REMOTE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;
const DRIVE = /^[A-Za-z]:/u;
const MAX_EXCLUSIONS_BYTES = 64 * 1024;
const MAX_EXCLUSIONS = 1000;
/** Declared Postman item IDs are UUIDs. Anything else stays out of the report. */
const DECLARED_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
const NOTE = /^[^\p{Cc}]{1,200}$/u;

/** Map any read or parse failure to a fixed code: parser text can quote input or a path. */
function asInputError(error: unknown, input: MigrationInputKind): MigrationInputError {
  if (error instanceof MigrationInputError) {
    return error.input === input ? error : new MigrationInputError(error.code, input);
  }
  const errno = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : '';
  let code: MigrationInputErrorCode = 'corrupt-input';
  if (errno === 'ENOENT' || errno === 'ENOTDIR') code = 'not-found';
  else if (errno === 'ELOOP') code = 'symlink-refused';
  else if (errno === 'EACCES' || errno === 'EPERM' || errno === 'EISDIR') code = 'unreadable';
  else if (/too large|too many|deeper than|limit/iu.test(message)) code = 'limit-exceeded';
  else if (/not a Postman collection|Unsupported collection file/u.test(message)) {
    code = 'unsupported-input';
  }
  if (input === 'exclusions' && (code === 'corrupt-input' || code === 'unsupported-input')) {
    code = 'invalid-exclusions';
  }
  return new MigrationInputError(code, input);
}

/** Resolve `source` inside the input root, refusing anything remote, absolute or linked. */
async function localTarget(source: string): Promise<{ target: string; info: Stats }> {
  const root = await realpath(process.cwd());
  if (
    !source ||
    source.includes('\0') ||
    isAbsolute(source) ||
    REMOTE.test(source) ||
    DRIVE.test(source) ||
    source.startsWith('\\\\')
  ) {
    throw new MigrationInputError('path-refused');
  }
  const target = resolve(root, source);
  const offset = relative(root, target);
  if (
    offset === '..' ||
    offset.startsWith('../') ||
    offset.startsWith('..\\') ||
    isAbsolute(offset)
  ) {
    throw new MigrationInputError('path-refused');
  }
  const info = await lstat(target);
  // A symlinked file, or a file under a symlinked folder, resolves somewhere else.
  if (info.isSymbolicLink() || (await realpath(target)) !== target) {
    throw new MigrationInputError('symlink-refused');
  }
  return { target, info };
}

/** Read through one descriptor, never more than cap + 1 bytes. */
async function readStaticInput(path: string, cap: number, identity: Stats): Promise<Buffer> {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(path, flags);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.dev !== identity.dev || info.ino !== identity.ino) {
      throw new MigrationInputError('input-changed');
    }
    if (info.size > cap) throw new MigrationInputError('limit-exceeded');
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= cap) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, cap - total + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);
      if (bytesRead === 0) return Buffer.concat(chunks, total);
      total += bytesRead;
      chunks.push(chunk.subarray(0, bytesRead));
    }
    // The file grew past the cap after it was checked.
    throw new MigrationInputError('limit-exceeded');
  } finally {
    await handle.close();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Declared item IDs of a single JSON document (`item` in v2.x, `items` in v3),
 * by the same pointers the analyser derives. A level where the importer kept a
 * different number of entries than the source has keeps pointers only, and a
 * repeated ID is not an identity.
 */
function declaredIds(raw: unknown, collection: Collection): Map<string, string> {
  const found = new Map<string, string>();
  const uses = new Map<string, number>();
  const walk = (node: unknown, imported: CollectionItem[], at: string): void => {
    if (!isRecord(node)) return;
    const children = Array.isArray(node.item) ? node.item : node.items;
    const entries = Array.isArray(children) ? children.filter(isRecord) : [];
    if (entries.length !== imported.length) return;
    entries.forEach((entry, index) => {
      const pointer = `${at}/${index}`;
      if (typeof entry.id === 'string' && DECLARED_ID.test(entry.id)) {
        const id = entry.id.toLowerCase();
        found.set(pointer, id);
        uses.set(id, (uses.get(id) ?? 0) + 1);
      }
      walk(entry, imported[index]?.items ?? [], pointer);
    });
  };
  walk(raw, collection.items ?? [], '');
  for (const [pointer, id] of found) {
    if ((uses.get(id) ?? 0) > 1) found.delete(pointer);
  }
  return found;
}

async function readSource(
  source: string
): Promise<PostmanLoadResult & { declaredIds?: Map<string, string> }> {
  const { target, info } = await localTarget(source);
  if (info.isDirectory()) {
    const parsed = await importPostmanFolder(target);
    if (!parsed) throw new MigrationInputError('unsupported-input');
    // The folder walk skips links instead of following them; the preflight refuses them.
    if (parsed.report.skippedSymlinks?.length) throw new MigrationInputError('symlink-refused');
    return parsed;
  }
  if (!info.isFile()) throw new MigrationInputError('unsupported-input');
  const read: { bytes?: Buffer } = {};
  const parsed = await loadPostmanFile(target, {}, async (path, cap) => {
    read.bytes = await readStaticInput(path, cap, info);
    return read.bytes;
  });
  if (!parsed) throw new MigrationInputError('unsupported-input');
  if (extname(target).toLowerCase() !== '.json' || !read.bytes) return parsed;
  // Already parsed once by the importer: this second parse only recovers declared IDs.
  const raw: unknown = JSON.parse(read.bytes.toString('utf8').replace(/^\uFEFF/u, ''));
  return { ...parsed, declaredIds: declaredIds(raw, parsed.collection) };
}

function note(value: unknown): string {
  if (typeof value !== 'string' || !NOTE.test(value) || !value.trim()) {
    throw new MigrationInputError('invalid-exclusions', 'exclusions');
  }
  return value.trim();
}

/** `{ "exclusions": [{ "id", "explanation", "approver" }] }`, from a local JSON file. */
async function readExclusions(path: string): Promise<MigrationExclusion[]> {
  const { target, info } = await localTarget(path);
  if (!info.isFile()) throw new MigrationInputError('invalid-exclusions', 'exclusions');
  const bytes = await readStaticInput(target, MAX_EXCLUSIONS_BYTES, info);
  const data: unknown = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''));
  const list = isRecord(data) ? data.exclusions : undefined;
  if (!Array.isArray(list) || list.length > MAX_EXCLUSIONS) {
    throw new MigrationInputError('invalid-exclusions', 'exclusions');
  }
  return list.map((entry): MigrationExclusion => {
    if (!isRecord(entry)) throw new MigrationInputError('invalid-exclusions', 'exclusions');
    return {
      id: note(entry.id),
      explanation: note(entry.explanation),
      approver: note(entry.approver),
    };
  });
}

/**
 * Inspect a local Postman export. Input problems throw `MigrationInputError`
 * with a fixed code; anything else thrown is an internal error.
 */
export async function inspectPostmanMigration(
  source: string,
  exclusionsPath?: string
): Promise<MigrationPreflightReport> {
  const parsed = await readSource(source).catch((error: unknown) => {
    throw asInputError(error, 'source');
  });
  let exclusions: MigrationExclusion[] = [];
  if (exclusionsPath !== undefined) {
    exclusions = await readExclusions(exclusionsPath).catch((error: unknown) => {
      throw asInputError(error, 'exclusions');
    });
  }
  return analyseMigration({ ...parsed, exclusions });
}
