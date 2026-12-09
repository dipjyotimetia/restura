/**
 * Base snapshots for folder sync (ADR 0047, phase 1).
 *
 * After every successful load or save of a file-backed collection, the
 * last-synced content of each file (sha256 + parsed document) is kept here so a
 * file that diverged in a synced folder can be 3-way merged. Snapshots live
 * under the app's userData (never inside the synced folder, so they never
 * sync), one JSON file per collection directory, keyed by a hash of the
 * canonical directory path. Bounded: per-collection bytes (an oversized file
 * keeps only its hash, which still detects divergence) and collection count
 * (least recently written evicted). Removed when a collection is closed.
 */

import { createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

export interface BaseFileSnapshot {
  sha256: string;
  /** Parsed content; absent when over the size budget or not parseable. */
  document?: unknown;
}

interface SnapshotFile {
  version: 1;
  directory: string;
  files: Record<string, BaseFileSnapshot>;
}

export interface SyncBaseStore {
  get(directory: string, relativePath: string): Promise<BaseFileSnapshot | undefined>;
  /** Record raw contents per relative path; `null` removes the entry. */
  record(directory: string, files: Record<string, string | null>): Promise<void>;
  forget(directory: string): Promise<void>;
}

export interface SyncBaseStoreOptions {
  rootDir: string;
  parse: (relativePath: string, raw: string) => unknown;
  maxBytesPerCollection?: number;
  maxCollections?: number;
}

export function sha256Hex(raw: string | Buffer): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function createSyncBaseStore(options: SyncBaseStoreOptions): SyncBaseStore {
  const { rootDir, parse } = options;
  const maxBytes = options.maxBytesPerCollection ?? 4 * 1024 * 1024;
  const maxCollections = options.maxCollections ?? 64;
  const cache = new Map<string, SnapshotFile>();
  // Serialise writes per collection so concurrent record() calls never interleave.
  const queues = new Map<string, Promise<void>>();

  const fileFor = (directory: string) =>
    path.join(rootDir, `${sha256Hex(directory).slice(0, 32)}.json`);

  async function load(directory: string): Promise<SnapshotFile> {
    const cached = cache.get(directory);
    if (cached) return cached;
    let snapshot: SnapshotFile = { version: 1, directory, files: {} };
    try {
      const parsed = JSON.parse(await fsp.readFile(fileFor(directory), 'utf8')) as SnapshotFile;
      if (parsed?.version === 1 && parsed.directory === directory && parsed.files) {
        snapshot = parsed;
      }
    } catch {
      // Missing or corrupt: start empty. A missing base degrades to a 2-way merge.
    }
    cache.set(directory, snapshot);
    return snapshot;
  }

  async function evict(keep: string): Promise<void> {
    const names = (await fsp.readdir(rootDir).catch(() => [] as string[])).filter((name) =>
      name.endsWith('.json')
    );
    if (names.length <= maxCollections) return;
    const stats = await Promise.all(
      names.map(async (name) => ({
        name,
        mtime: (await fsp.stat(path.join(rootDir, name)).catch(() => null))?.mtimeMs ?? 0,
      }))
    );
    stats.sort((a, b) => a.mtime - b.mtime);
    for (const { name } of stats.slice(0, names.length - maxCollections)) {
      if (name === path.basename(keep)) continue;
      await fsp.rm(path.join(rootDir, name), { force: true });
    }
    for (const [directory] of cache) {
      if (fileFor(directory) !== keep) cache.delete(directory);
    }
  }

  function enqueue(directory: string, task: () => Promise<void>): Promise<void> {
    const next = (queues.get(directory) ?? Promise.resolve()).then(task, task);
    queues.set(directory, next);
    return next;
  }

  return {
    async get(directory, relativePath) {
      await queues.get(directory);
      return (await load(directory)).files[relativePath];
    },

    record(directory, files) {
      return enqueue(directory, async () => {
        const snapshot = await load(directory);
        for (const [relativePath, raw] of Object.entries(files)) {
          if (raw === null) {
            delete snapshot.files[relativePath];
            continue;
          }
          const document = parse(relativePath, raw);
          snapshot.files[relativePath] =
            document === undefined
              ? { sha256: sha256Hex(raw) }
              : { sha256: sha256Hex(raw), document };
        }
        let budget = maxBytes;
        for (const entry of Object.values(snapshot.files)) {
          if (!('document' in entry)) continue;
          const size = Buffer.byteLength(JSON.stringify(entry.document) ?? '');
          if (size > budget) delete entry.document;
          else budget -= size;
        }
        const target = fileFor(directory);
        await fsp.mkdir(rootDir, { recursive: true });
        const temp = `${target}.${process.pid}.tmp`;
        await fsp.writeFile(temp, JSON.stringify(snapshot), { mode: 0o600 });
        await fsp.rename(temp, target);
        await evict(target);
      });
    },

    forget(directory) {
      return enqueue(directory, async () => {
        cache.delete(directory);
        await fsp.rm(fileFor(directory), { force: true });
      });
    },
  };
}
