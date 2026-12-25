/**
 * electron-store factory that never destroys an unreadable store file.
 *
 * conf 16 (electron-store 12) changed `clearInvalidConfig`: a READ of a store
 * that fails to decrypt / parse / validate now immediately overwrites the file
 * on disk, where conf 15 left it until the next write. Every encrypted store in
 * the app used `clearInvalidConfig: true`, so a wrong/rotated key (see
 * `security/encrypted-key.ts`) or a damaged file silently lost the user's data.
 *
 * `createResilientStore` constructs with `clearInvalidConfig: false`, probes the
 * file, and — only for the three "file is unreadable" error classes conf itself
 * would have cleared — renames the file to `<name>.corrupt-<ISO>.json` (keeping
 * the newest MAX_CORRUPT_BACKUPS) before constructing a fresh store. The backup
 * is still encrypted with whatever key wrote it; contents are never logged.
 * Any other error (EACCES, EBUSY, ...) is rethrown untouched.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createLogger } from '@shared/runtime/logger';

const log = createLogger('resilient-store');

// electron-store is ESM-only; .default is the constructor under Node 22+.
const getStoreCtor = () => require('electron-store').default;

export const MAX_CORRUPT_BACKUPS = 3;

/** A store whose unreadable file was set aside, so everything in it is missing. */
export interface ResetStoreFile {
  store: string;
  /** File name of the kept original, next to the store. */
  keptAs: string;
}

const resetFiles: ResetStoreFile[] = [];
const resetListeners = new Set<(file: ResetStoreFile) => void>();

/** Stores reset since the app started; they open on first use, so more can follow. */
export function listResetStoreFiles(): readonly ResetStoreFile[] {
  return resetFiles;
}

export function onStoreFileReset(listener: (file: ResetStoreFile) => void): () => void {
  resetListeners.add(listener);
  return () => resetListeners.delete(listener);
}

function announceReset(file: ResetStoreFile): void {
  resetFiles.push(file);
  for (const listener of resetListeners) listener(file);
}

export interface ResilientStoreOptions {
  name: string;
  encryptionKey?: string;
  /** Absolute dir, or relative to userData. Defaults to userData. */
  cwd?: string;
  [key: string]: unknown;
}

export interface ResilientStore {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
  delete: (key: string) => void;
  clear: () => void;
  has: (key: string) => boolean;
  store: Record<string, unknown>;
  path: string;
}

/** The errors conf's `clearInvalidConfig` would have wiped the file for. */
function isUnreadableFileError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'SyntaxError' ||
    err.constructor.name === 'DecryptionError' ||
    err.constructor.name === 'SchemaViolationError'
  );
}

function resolveStorePath(options: ResilientStoreOptions): string {
  const ext = typeof options['fileExtension'] === 'string' ? options['fileExtension'] : 'json';
  let dir = options.cwd;
  if (!dir || !path.isAbsolute(dir)) {
    const { app } = require('electron') as typeof import('electron');
    dir = options.cwd ? path.join(app.getPath('userData'), options.cwd) : app.getPath('userData');
  }
  return path.join(dir, ext ? `${options.name}.${ext}` : options.name);
}

function backupName(base: string, when: Date): string {
  return `${base}.corrupt-${when.toISOString().replace(/[:.]/g, '-')}.json`;
}

function backupUnreadableFile(file: string): string {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file));
  const prefix = `${base}.corrupt-`;
  const listBackups = () =>
    fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
      .sort();
  const newest = listBackups().at(-1);
  let when = new Date();
  // Fixed-width timestamps sort chronologically. Bump the ms until the name
  // sorts after every existing backup: several resets in one millisecond (or a
  // pruned earlier name) must not reuse a slot that sorts as the oldest, or
  // pruning would delete the newest backup.
  if (newest !== undefined && backupName(base, when) <= newest) {
    const stamp = newest.slice(prefix.length, -'.json'.length);
    // `2026-12-16T13-50-53-769Z` back to `2026-12-16T13:50:53.769Z`.
    const iso = stamp.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
    const last = Date.parse(iso);
    when = new Date((Number.isNaN(last) ? when.getTime() : last) + 1);
    while (backupName(base, when) <= newest) when = new Date(when.getTime() + 1);
  }
  const target = backupName(base, when);
  fs.renameSync(file, path.join(dir, target));
  try {
    // The backup outlives the handle lifecycle; keep it owner-only.
    fs.chmodSync(path.join(dir, target), 0o600);
  } catch {
    // Best effort (e.g. filesystems without POSIX modes).
  }
  log.warn('unreadable store file preserved before reset', { store: base, backup: target });

  const existing = listBackups();
  for (const old of existing.slice(0, Math.max(0, existing.length - MAX_CORRUPT_BACKUPS))) {
    try {
      fs.unlinkSync(path.join(dir, old));
    } catch {
      // Best-effort pruning.
    }
  }
  return target;
}

function open(options: ResilientStoreOptions): ResilientStore {
  const Store = getStoreCtor();
  const store = new Store({ ...options, clearInvalidConfig: false }) as ResilientStore;
  // Constructing does not necessarily read; force one validated read.
  void store.store;
  return store;
}

export function createResilientStore<T = ResilientStore>(options: ResilientStoreOptions): T {
  try {
    return open(options) as T;
  } catch (err) {
    if (!isUnreadableFileError(err)) throw err;
    log.warn('store file unreadable (wrong key, corruption or schema violation)', {
      store: options.name,
      reason: err instanceof Error ? err.constructor.name : 'unknown',
    });
    let keptAs: string;
    try {
      keptAs = backupUnreadableFile(resolveStorePath(options));
    } catch (backupErr) {
      // Refuse to open (and thereby overwrite) a file we could not preserve.
      log.error('could not back up unreadable store file; leaving it in place', {
        store: options.name,
        error: backupErr instanceof Error ? backupErr.message : String(backupErr),
      });
      throw err;
    }
    announceReset({ store: options.name, keptAs });
    return open(options) as T;
  }
}
