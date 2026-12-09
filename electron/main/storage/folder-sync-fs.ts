/**
 * Filesystem helpers for folder sync (ADR 0047): symlink-safe writes, the
 * managed-files manifest, and the userData archive of overwritten files.
 */

import { randomBytes } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { app } from 'electron';
import { getAllowedRootForPath } from './file-operations';
import { sha256Hex } from './sync-base-store';

const ARCHIVE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const ARCHIVE_MAX_BYTES = 200 * 1024 * 1024;

export function isSafeRelative(relativePath: string): boolean {
  return (
    !path.isAbsolute(relativePath) &&
    !relativePath.split(/[/\\]/).some((segment) => segment === '..' || segment === '')
  );
}

export async function readOrNull(filePath: string): Promise<string | null> {
  try {
    return await fsp.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

export async function exists(filePath: string): Promise<boolean> {
  return fsp.stat(filePath).then(
    () => true,
    () => false
  );
}

export async function assertNoSymlinkBetween(root: string, target: string): Promise<void> {
  const trusted = await fsp.realpath(root);
  const realParent = await fsp.realpath(path.dirname(target));
  if (realParent !== trusted && !realParent.startsWith(`${trusted}${path.sep}`)) {
    throw new Error(`Refusing to write through a symbolic link: ${target}`);
  }
  const stat = await fsp.lstat(target).catch(() => null);
  if (stat?.isSymbolicLink())
    throw new Error(`Refusing to write through a symbolic link: ${target}`);
}

/** Mark a file as Restura-managed so it loads (and saves) as its own request. */
export async function addToManifest(directoryPath: string, relativePath: string): Promise<void> {
  const trustedRoot = getAllowedRootForPath(directoryPath);
  const target = path.join(directoryPath, '.restura-managed-files.json');
  if (!trustedRoot || !isSafeRelative(relativePath)) throw new Error('Access denied');
  await assertNoSymlinkBetween(trustedRoot, target);
  let manifest: { version: 1; files: string[] } & Record<string, unknown> = {
    version: 1,
    files: [],
  };
  const raw = await readOrNull(target);
  if (raw !== null) {
    const parsed = JSON.parse(raw) as { version?: unknown; files?: unknown };
    if (parsed.version !== 1 || !Array.isArray(parsed.files)) throw new Error('Unknown manifest');
    manifest = parsed as typeof manifest;
  }
  if (!manifest.files.includes(relativePath)) manifest.files.push(relativePath);
  const temp = `${target}.restura-${process.pid}-${Date.now()}.tmp`;
  await fsp.writeFile(temp, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  await fsp.rename(temp, target);
}

/** Keep what is overwritten or removed under userData (0600), pruned by age and size. */
export async function archive(dirKey: string, name: string, content: string): Promise<void> {
  const root = path.join(app.getPath('userData'), 'sync-conflicts');
  const folder = path.join(root, sha256Hex(dirKey).slice(0, 16));
  await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
  // Unique per call: same-named files in other folders, or two writes in one
  // millisecond, must never overwrite an earlier archived copy.
  const unique = `${Date.now()}-${sha256Hex(name).slice(0, 8)}-${randomBytes(4).toString('hex')}`;
  await fsp.writeFile(path.join(folder, `${unique}-${path.basename(name)}`), content, {
    mode: 0o600,
    flag: 'wx',
  });
  await pruneArchive(root).catch(() => undefined);
}

export async function pruneArchive(root: string): Promise<void> {
  const entries: Array<{ file: string; mtime: number; size: number }> = [];
  for (const entry of await fsp.readdir(root, { recursive: true })) {
    const file = path.join(root, entry);
    const stat = await fsp.stat(file).catch(() => null);
    if (stat?.isFile()) entries.push({ file, mtime: stat.mtimeMs, size: stat.size });
  }
  entries.sort((a, b) => a.mtime - b.mtime);
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  const cutoff = Date.now() - ARCHIVE_MAX_AGE_MS;
  for (const entry of entries) {
    if (entry.mtime >= cutoff && total <= ARCHIVE_MAX_BYTES) break;
    await fsp.rm(entry.file, { force: true });
    total -= entry.size;
  }
}

export async function waitForStableFile(filePath: string): Promise<boolean> {
  let previous = '';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const stat = await fsp.stat(filePath).catch(() => null);
    if (!stat) return false;
    const current = `${stat.size}:${stat.mtimeMs}`;
    if (current === previous) return true;
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}
