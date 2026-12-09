/**
 * Runtime-neutral share stores (ADR 0047 phase 3): an in-memory store for
 * tests and an R2-backed store for Cloudflare. Metadata lives in R2
 * `customMetadata` (no D1); the filesystem store for self-host is in
 * `share-store-fs.ts` (Node-only imports).
 */

import { SHARE_TOMBSTONE_MS } from '@shared/share/contract';
import type { ShareMeta, ShareRecord, ShareStore } from '../adapters';
import type { R2BucketLike } from '../env';

export class MemoryShareStore implements ShareStore {
  private readonly records = new Map<string, ShareRecord>();

  async put(id: string, envelope: string, meta: ShareMeta): Promise<void> {
    this.records.set(id, { envelope, meta: { ...meta } });
  }

  async get(id: string): Promise<ShareRecord | null> {
    const record = this.records.get(id);
    return record ? { envelope: record.envelope, meta: { ...record.meta } } : null;
  }

  async delete(id: string): Promise<void> {
    this.records.delete(id);
  }

  async sweepExpired(now: number): Promise<number> {
    let removed = 0;
    for (const [id, record] of this.records) {
      if (Date.parse(record.meta.expiresAt) + SHARE_TOMBSTONE_MS <= now) {
        this.records.delete(id);
        removed++;
      }
    }
    return removed;
  }
}

export function metaToStrings(meta: ShareMeta): Record<string, string> {
  return {
    size: String(meta.size),
    createdAt: meta.createdAt,
    expiresAt: meta.expiresAt,
    deleteTokenHash: meta.deleteTokenHash,
    ...(meta.blocked ? { blocked: 'true' } : {}),
  };
}

/** Parses stored metadata; anything malformed is treated as missing (never served). */
export function metaFromStrings(raw: Record<string, unknown> | undefined): ShareMeta | null {
  if (!raw) return null;
  const { size, createdAt, expiresAt, deleteTokenHash, blocked } = raw;
  if (
    typeof createdAt !== 'string' ||
    typeof expiresAt !== 'string' ||
    typeof deleteTokenHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(deleteTokenHash) ||
    Number.isNaN(Date.parse(expiresAt))
  ) {
    return null;
  }
  const n = Number(size);
  return {
    size: Number.isFinite(n) ? n : 0,
    createdAt,
    expiresAt,
    deleteTokenHash,
    ...(blocked === true || blocked === 'true' ? { blocked: true } : {}),
  };
}

const R2_PREFIX = 'shares/';

/**
 * Cloudflare R2 store, built per request from `env.SHARE_BUCKET`. Expired
 * objects answer 410 and are deleted lazily once the tombstone window has
 * passed; configure an R2 lifecycle rule (delete after 37 days: the longest
 * TTL plus the tombstone window) to reclaim the rest.
 */
export class R2ShareStore implements ShareStore {
  private readonly bucket: R2BucketLike;

  constructor(bucket: R2BucketLike) {
    this.bucket = bucket;
  }

  async put(id: string, envelope: string, meta: ShareMeta): Promise<void> {
    await this.bucket.put(R2_PREFIX + id, envelope, {
      customMetadata: metaToStrings(meta),
      httpMetadata: { contentType: 'application/json' },
    });
  }

  async get(id: string): Promise<ShareRecord | null> {
    const object = await this.bucket.get(R2_PREFIX + id);
    if (!object) return null;
    const meta = metaFromStrings(object.customMetadata);
    if (!meta) return null;
    return { envelope: await object.text(), meta };
  }

  async delete(id: string): Promise<void> {
    await this.bucket.delete(R2_PREFIX + id);
  }
}
