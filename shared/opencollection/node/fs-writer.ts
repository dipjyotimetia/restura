import { createHash, randomUUID } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { collectionToBundledYAML, collectionToLayoutFiles } from '../layout';
import type { OpenCollection } from '../schemas';
import { loadCollectionFromDir } from './fs-reader';
import { trackCollectionWrite } from './write-tracker';

const MANIFEST_FILE = '.restura-managed-files.json';

/**
 * Write a bundled OpenCollection YAML file.
 *
 * **Caller MUST validate that `path` is in an allowed directory.** This
 * function does no path-traversal checking. See `electron/main/storage/file-operations.ts:isPathSafe`.
 */
export function saveCollectionToFile(oc: OpenCollection, path: string): Promise<void> {
  return trackCollectionWrite(
    (async () => {
      await writeFile(path, collectionToBundledYAML(oc), 'utf8');
    })()
  );
}

/**
 * Write a directory-layout OpenCollection: emits `opencollection.yml` at
 * `dir`, then one subdirectory per folder (with optional `_folder.yaml`)
 * and one `.yaml` file per request.
 *
 * **Caller MUST validate that `dir` is in an allowed directory.** This
 * function will create subdirectories and files freely under `dir`. See
 * `electron/main/storage/file-operations.ts:isPathSafe`.
 */
export interface SaveCollectionDirectoryOptions {
  /** Files the caller established as belonging to a loaded OpenCollection layout. */
  previousManagedFiles?: string[];
  /** Lexical allowlist root whose resolved real path must contain the destination. */
  trustedRoot?: string;
  /** Snapshot captured by the caller before staging, used for optimistic concurrency. */
  expectedPreviousFingerprints?: Record<string, string | null>;
  /** Snapshot of the ownership manifest itself; null means it did not exist. */
  expectedManifestFingerprint?: string | null;
  /** The layout to write, when it is not simply all of `oc` (see collection-unreadable.ts). */
  layoutFiles?: Record<string, string | Uint8Array>;
  /** Restura's own files (POSIX paths) that this save leaves alone: they stay in the manifest. */
  keptFiles?: string[];
  /** @internal Deterministic coordination hook used by transaction tests. */
  beforeMutation?: (relativePath: string) => Promise<void>;
}

/** Paths are relative and POSIX. */
export interface SaveCollectionDirectoryResult {
  managedFiles: string[];
  removedFiles: string[];
  /** Hashes of the staged bytes, captured before destination mutation. */
  fingerprints: Record<string, string>;
}

/** Tracked (see write-tracker.ts) so quit waits for a save in progress. */
export function saveCollectionToDir(
  oc: OpenCollection,
  dir: string,
  options: SaveCollectionDirectoryOptions = {}
): Promise<SaveCollectionDirectoryResult> {
  return trackCollectionWrite(saveCollectionToDirNow(oc, dir, options));
}

async function saveCollectionToDirNow(
  oc: OpenCollection,
  dir: string,
  options: SaveCollectionDirectoryOptions
): Promise<SaveCollectionDirectoryResult> {
  await assertNotSymlink(dir);
  if (options.trustedRoot) await assertWithinRealRoot(dir, options.trustedRoot);
  await mkdir(dir, { recursive: true });
  // Not next to `dir`: that is another drive when it is the root of a share or a
  // USB stick, and often a folder the user may not write to.
  const staging = await mkdtemp(join(tmpdir(), 'restura-stage-'));
  try {
    await writeCollectionLayout(options.layoutFiles ?? collectionToLayoutFiles(oc), staging);
    // Refuse to touch the destination unless the complete staged document can
    // be parsed back through the same schema used on load.
    await loadCollectionFromDir(staging);
    return await reconcileManagedFiles(
      staging,
      resolve(dir),
      options.previousManagedFiles ?? [],
      options.previousManagedFiles !== undefined,
      options.expectedPreviousFingerprints ?? {},
      options.expectedManifestFingerprint,
      options.keptFiles ?? [],
      options.beforeMutation
    );
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function writeCollectionLayout(
  files: Record<string, string | Uint8Array>,
  dir: string
): Promise<void> {
  for (const [relativePath, contents] of Object.entries(files)) {
    const target = join(dir, ...relativePath.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
}

async function reconcileManagedFiles(
  staging: string,
  destination: string,
  callerManagedFiles: string[],
  callerOwnershipIsAuthoritative: boolean,
  expectedPreviousFingerprints: Record<string, string | null>,
  expectedManifestFingerprint: string | null | undefined,
  keptFiles: string[],
  beforeMutation: ((relativePath: string) => Promise<void>) | undefined
): Promise<SaveCollectionDirectoryResult> {
  const nextFiles = (await listFiles(staging)).filter(isManagedCollectionFile);
  const fingerprints = Object.fromEntries(
    await Promise.all(
      nextFiles.map(async (file) => [
        file,
        createHash('sha256')
          .update(await readFile(safeManagedPath(staging, file)!))
          .digest('hex'),
      ])
    )
  );
  const nextSet = new Set(nextFiles);
  // Never written or removed here, and never forgotten: a later save may own them again.
  const kept = new Set(keptFiles.map(toPosix));
  const listed = [...new Set([...nextFiles, ...kept])].filter(isManagedCollectionFile).sort();
  const manifestFiles = callerOwnershipIsAuthoritative ? null : await readManifest(destination);
  const previousFiles = (
    callerOwnershipIsAuthoritative ? callerManagedFiles : (manifestFiles ?? [])
  )
    .map(toPosix)
    .filter((file) => isManagedCollectionFile(file) && !kept.has(file));
  const previousSet = new Set(previousFiles);

  // Remove only paths Restura recorded as managed on the previous successful
  // save. Unrelated files (README, .git, user fixtures) are never inferred or
  // deleted.
  const stale = previousFiles.filter((file) => !nextSet.has(file));
  const affected = [...new Set([...previousFiles, ...nextFiles, MANIFEST_FILE])];
  const backup = await mkdtemp(join(tmpdir(), 'restura-backup-'));
  const backedUp: string[] = [];
  const mutations: Array<{ file: string; writtenFingerprint: string | null }> = [];

  try {
    // Validate every destination path before mutating anything. This prevents
    // a forged manifest or an intermediate symlink from escaping the root.
    for (const file of affected) await assertNoSymlinkPath(destination, file);
    if (expectedManifestFingerprint !== undefined) {
      await assertFingerprintUnchanged(destination, MANIFEST_FILE, expectedManifestFingerprint);
    }
    for (const file of nextFiles) {
      if (!previousSet.has(file)) await assertUnownedTargetAbsent(destination, file);
    }
    for (const file of previousFiles) {
      if (Object.hasOwn(expectedPreviousFingerprints, file)) {
        await assertFingerprintUnchanged(
          destination,
          file,
          expectedPreviousFingerprints[file] ?? null
        );
      }
    }

    for (const file of affected) {
      const source = safeManagedPath(destination, file);
      const target = safeManagedPath(backup, file);
      if (!source || !target) throw new Error(`Unsafe managed collection path: ${file}`);
      try {
        if (!(await lstat(source)).isFile()) continue;
        await mkdir(dirname(target), { recursive: true });
        await copyFile(source, target);
        backedUp.push(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }

    try {
      for (const file of stale) {
        await beforeMutation?.(file);
        if (Object.hasOwn(expectedPreviousFingerprints, file)) {
          await assertFingerprintUnchanged(
            destination,
            file,
            expectedPreviousFingerprints[file] ?? null
          );
        }
        const target = safeManagedPath(destination, file);
        if (!target) throw new Error(`Unsafe managed collection path: ${file}`);
        await unlink(target).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        mutations.push({ file, writtenFingerprint: null });
      }

      for (const file of nextFiles) {
        await beforeMutation?.(file);
        if (previousSet.has(file) && Object.hasOwn(expectedPreviousFingerprints, file)) {
          await assertFingerprintUnchanged(
            destination,
            file,
            expectedPreviousFingerprints[file] ?? null
          );
        } else if (!previousSet.has(file)) {
          await assertUnownedTargetAbsent(destination, file);
        }
        const source = safeManagedPath(staging, file);
        const target = safeManagedPath(destination, file);
        if (!source || !target) throw new Error(`Unsafe managed collection path: ${file}`);
        if ((await fingerprintManagedFile(destination, file)) === fingerprints[file]) continue;
        await mkdir(dirname(target), { recursive: true });
        await copyFile(source, target);
        mutations.push({ file, writtenFingerprint: fingerprints[file] ?? null });
      }

      if (expectedManifestFingerprint !== undefined) {
        await assertFingerprintUnchanged(destination, MANIFEST_FILE, expectedManifestFingerprint);
      }
      await writeManifest(destination, listed);
    } catch (error) {
      // Roll back only paths Restura actually mutated, and only while their
      // current bytes still match what Restura wrote. Concurrent external
      // changes always win and are never replaced with stale backup data.
      for (const mutation of [...mutations].reverse()) {
        if (
          (await fingerprintManagedFile(destination, mutation.file)) !== mutation.writtenFingerprint
        ) {
          continue;
        }
        const file = mutation.file;
        const target = safeManagedPath(destination, file);
        if (target) await unlink(target).catch(() => undefined);
        if (backedUp.includes(file)) {
          const source = safeManagedPath(backup, file);
          if (!source || !target) continue;
          await mkdir(dirname(target), { recursive: true });
          await copyFile(source, target);
        }
      }
      throw error;
    }
  } finally {
    await rm(backup, { recursive: true, force: true });
  }

  // Best-effort pruning of directories that became empty after stale files
  // were removed. rmdir deliberately fails when an unrelated file remains.
  const staleDirs = [...new Set(stale.map((file) => dirname(file)).filter((p) => p !== '.'))].sort(
    (a, b) => b.length - a.length
  );
  for (const relDir of staleDirs) {
    const target = safeManagedPath(destination, relDir);
    if (target) await rmdir(target).catch(() => undefined);
  }
  return { managedFiles: nextFiles, removedFiles: stale, fingerprints };
}

async function writeManifest(destination: string, files: string[]): Promise<void> {
  const target = join(destination, MANIFEST_FILE);
  const text = `${JSON.stringify({ version: 1, files }, null, 2)}\n`;
  if ((await readFile(target, 'utf8').catch(() => undefined)) === text) return;
  // In the same folder, as a rename cannot cross drives. A name that no user file has.
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: 'wx' });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Manifests written on Windows used to list `users\\get.yaml`. */
const toPosix = (file: string): string => file.replaceAll('\\', '/');

async function assertUnownedTargetAbsent(root: string, relativePath: string): Promise<void> {
  const target = safeManagedPath(root, relativePath);
  if (!target) throw new Error(`Unsafe managed collection path: ${relativePath}`);
  try {
    await lstat(target);
    throw new Error(`Refusing to overwrite unowned file: ${relativePath}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function assertFingerprintUnchanged(
  root: string,
  relativePath: string,
  expected: string | null
): Promise<void> {
  const target = safeManagedPath(root, relativePath);
  if (!target) throw new Error(`Unsafe managed collection path: ${relativePath}`);
  const actual = await fingerprintManagedFile(root, relativePath);
  if (actual !== expected) {
    throw new Error(`Managed collection file changed since it was loaded: ${relativePath}`);
  }
}

async function fingerprintManagedFile(root: string, relativePath: string): Promise<string | null> {
  const target = safeManagedPath(root, relativePath);
  if (!target) return null;
  try {
    return createHash('sha256')
      .update(await readFile(target))
      .digest('hex');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return null;
  }
}

function isManagedCollectionFile(file: string): boolean {
  if (file.length === 0 || isAbsolute(file)) return false;
  const normalized = toPosix(file);
  if (normalized.split('/').some((part) => part === '..')) return false;
  if (normalized === 'opencollection.yml' || normalized === 'opencollection.yaml') return true;
  if (normalized.endsWith('/_folder.yml') || normalized.endsWith('/_folder.yaml')) return true;
  return /\.ya?ml$/i.test(normalized) && !normalized.startsWith('.');
}

async function listFiles(root: string, current = root): Promise<string[]> {
  const entries = await readdir(current, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(root, full)));
    else if (entry.isFile()) files.push(toPosix(relative(root, full)));
  }
  return files.sort();
}

async function readManifest(dir: string): Promise<string[] | null> {
  try {
    const parsed = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8')) as {
      version?: unknown;
      files?: unknown;
    };
    if (parsed.version !== 1 || !Array.isArray(parsed.files)) return null;
    return parsed.files.filter((file): file is string => typeof file === 'string');
  } catch {
    return null;
  }
}

function safeManagedPath(root: string, relativePath: string): string | null {
  const resolvedRoot = resolve(root);
  const candidate = resolve(resolvedRoot, relativePath);
  return candidate.startsWith(`${resolvedRoot}${sep}`) ? candidate : null;
}

async function assertNotSymlink(target: string): Promise<void> {
  try {
    if ((await lstat(target)).isSymbolicLink()) {
      throw new Error(`Refusing to write collection through symbolic link: ${target}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function assertWithinRealRoot(target: string, trustedRoot: string): Promise<void> {
  const realRoot = await realpath(trustedRoot);
  let existing = resolve(target);
  for (;;) {
    try {
      const realExisting = await realpath(existing);
      if (realExisting !== realRoot && !realExisting.startsWith(`${realRoot}${sep}`)) {
        throw new Error(`Refusing to write collection through symbolic link: ${target}`);
      }
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(existing);
      if (parent === existing) throw error;
      existing = parent;
    }
  }
}

async function assertNoSymlinkPath(root: string, relativePath: string): Promise<void> {
  let current = resolve(root);
  await assertNotSymlink(current);
  for (const segment of relativePath.split('/').filter(Boolean)) {
    current = join(current, segment);
    await assertNotSymlink(current);
  }
}
