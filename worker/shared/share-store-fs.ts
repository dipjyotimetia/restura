/**
 * Self-host filesystem share store (ADR 0047 phase 3). Node only. Each share
 * is `<id>.json` (the envelope) plus `<id>.meta.json` (ShareMeta). Wired by
 * `worker/node-entry.ts` only when `SHARE_ENABLED=true`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { SHARE_TOMBSTONE_MS } from '@shared/share/contract';
import type { ShareMeta, ShareRecord, ShareStore } from '../adapters';
import { metaFromStrings } from './share-store';

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const META_SUFFIX = '.meta.json';
const BODY_SUFFIX = '.json';
/** A body with no metadata is an interrupted put; remove it once this old. */
const ORPHAN_AGE_MS = 60 * 60 * 1000;

export class FsShareStore implements ShareStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private paths(id: string): { body: string; meta: string } {
    // The handler validates ids too; this keeps the store safe on its own.
    if (!SAFE_ID.test(id)) throw new Error('Invalid share id');
    return {
      body: path.join(this.dir, `${id}.json`),
      meta: path.join(this.dir, `${id}${META_SUFFIX}`),
    };
  }

  async put(id: string, envelope: string, meta: ShareMeta): Promise<void> {
    const p = this.paths(id);
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    // Body first, then metadata: a share without metadata is never served.
    await fs.writeFile(p.body, envelope, { mode: 0o600, flag: 'wx' });
    await fs.writeFile(p.meta, JSON.stringify(meta), { mode: 0o600, flag: 'wx' });
  }

  async get(id: string): Promise<ShareRecord | null> {
    const p = this.paths(id);
    let meta: ReturnType<typeof metaFromStrings>;
    try {
      meta = metaFromStrings(JSON.parse(await fs.readFile(p.meta, 'utf-8')));
    } catch (error) {
      // Missing or corrupt metadata: the share is not servable (404, not 500).
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) {
        return null;
      }
      throw error;
    }
    if (!meta) return null;
    try {
      return { envelope: await fs.readFile(p.body, 'utf-8'), meta };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async delete(id: string): Promise<void> {
    const p = this.paths(id);
    await fs.rm(p.meta, { force: true });
    await fs.rm(p.body, { force: true });
  }

  async sweepExpired(now: number): Promise<number> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.dir);
    } catch {
      return 0;
    }
    let removed = 0;
    const names = new Set(entries);
    for (const name of entries) {
      if (!name.endsWith(META_SUFFIX) && name.endsWith(BODY_SUFFIX)) {
        const id = name.slice(0, -BODY_SUFFIX.length);
        if (!SAFE_ID.test(id) || names.has(`${id}${META_SUFFIX}`)) continue;
        try {
          const stat = await fs.stat(path.join(this.dir, name));
          if (stat.mtimeMs + ORPHAN_AGE_MS <= now) {
            await fs.rm(path.join(this.dir, name), { force: true });
            removed++;
          }
        } catch {
          /* raced with a put or delete */
        }
        continue;
      }
      if (!name.endsWith(META_SUFFIX)) continue;
      const id = name.slice(0, -META_SUFFIX.length);
      if (!SAFE_ID.test(id)) continue;
      try {
        const record = await this.get(id);
        if (!record || Date.parse(record.meta.expiresAt) + SHARE_TOMBSTONE_MS <= now) {
          await this.delete(id);
          removed++;
        }
      } catch {
        /* unreadable entry: leave it for the operator */
      }
    }
    return removed;
  }
}
