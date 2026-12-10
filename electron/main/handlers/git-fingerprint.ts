/**
 * Content fingerprint of a collection folder, so the renderer can tell whether
 * a git operation changed any file (ADR 0047). Read-only and bounded: files
 * are streamed, never followed out of the folder, and special files are skipped.
 */

import { createHash, type Hash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import * as path from 'node:path';

export interface FingerprintLimits {
  /** Past this many files the answer is "unknown" (null): the caller treats it as changed. */
  maxFiles?: number;
  /** Larger files are hashed by size and mtime instead of content. */
  maxHashBytes?: number;
}

const DEFAULT_MAX_FILES = 20_000;
const DEFAULT_MAX_HASH_BYTES = 16 * 1024 * 1024;
// O_NOFOLLOW does not exist on Windows; the lstat check below still applies there.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

async function hashFile(filePath: string, hash: Hash): Promise<void> {
  const handle = await open(filePath, OPEN_FLAGS);
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      hash.update(chunk as Buffer);
    }
  } finally {
    await handle.close();
  }
}

/** `files` are paths relative to `dir` (from `git ls-files`). */
export async function fingerprintFiles(
  dir: string,
  files: string[],
  limits: FingerprintLimits = {}
): Promise<string | null> {
  if (files.length > (limits.maxFiles ?? DEFAULT_MAX_FILES)) return null;
  const maxBytes = limits.maxHashBytes ?? DEFAULT_MAX_HASH_BYTES;
  const root = await realpath(dir);
  const hash = createHash('sha256');
  for (const rel of [...files].sort()) {
    const abs = path.join(dir, rel);
    hash.update(`${rel}\0`);
    try {
      // A parent directory that resolves outside the folder is never read.
      if (!isInside(root, await realpath(path.dirname(abs)))) {
        hash.update('<outside>');
      } else {
        const stat = await lstat(abs);
        if (stat.isSymbolicLink()) hash.update(`link:${await readlink(abs)}`);
        else if (!stat.isFile()) hash.update('<special>');
        else if (stat.size > maxBytes) hash.update(`size:${stat.size}:${stat.mtimeMs}`);
        else await hashFile(abs, hash);
      }
    } catch {
      hash.update('<missing>');
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}
