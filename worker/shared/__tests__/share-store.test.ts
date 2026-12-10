import { SHARE_TOMBSTONE_MS } from '@shared/share/contract';
import { describe, expect, it } from 'vitest';
import type { ShareMeta } from '../../adapters';
import type { R2BucketLike } from '../../env';
import { MemoryShareStore, metaFromStrings, metaToStrings, R2ShareStore } from '../share-store';

const HASH = 'a'.repeat(64);

function meta(overrides: Partial<ShareMeta> = {}): ShareMeta {
  return {
    size: 42,
    createdAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-01-08T00:00:00.000Z',
    deleteTokenHash: HASH,
    ...overrides,
  };
}

describe('metaToStrings / metaFromStrings', () => {
  it('round-trips metadata without a blocked flag', () => {
    const strings = metaToStrings(meta());
    expect(strings).toEqual({
      size: '42',
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-08T00:00:00.000Z',
      deleteTokenHash: HASH,
    });
    expect(strings).not.toHaveProperty('blocked');
    expect(metaFromStrings(strings)).toEqual(meta());
  });

  it('round-trips the blocked flag as the string "true"', () => {
    const strings = metaToStrings(meta({ blocked: true }));
    expect(strings.blocked).toBe('true');
    expect(metaFromStrings(strings)).toEqual(meta({ blocked: true }));
  });

  it('accepts a boolean blocked flag (filesystem JSON metadata)', () => {
    expect(metaFromStrings({ ...metaToStrings(meta()), blocked: true })?.blocked).toBe(true);
  });

  it('ignores blocked values other than true', () => {
    const parsed = metaFromStrings({ ...metaToStrings(meta()), blocked: 'false' });
    expect(parsed).not.toHaveProperty('blocked');
  });

  it('treats missing metadata as missing', () => {
    expect(metaFromStrings(undefined)).toBeNull();
  });

  it.each([
    ['createdAt not a string', { createdAt: 1 }],
    ['expiresAt not a string', { expiresAt: undefined }],
    ['deleteTokenHash not a string', { deleteTokenHash: 5 }],
    ['deleteTokenHash not hex sha-256', { deleteTokenHash: 'Z'.repeat(64) }],
    ['deleteTokenHash wrong length', { deleteTokenHash: 'a'.repeat(63) }],
    ['expiresAt unparseable', { expiresAt: 'not a date' }],
  ])('rejects malformed metadata: %s', (_label, patch) => {
    expect(metaFromStrings({ ...metaToStrings(meta()), ...patch })).toBeNull();
  });

  it('falls back to size 0 when size is not a finite number', () => {
    expect(metaFromStrings({ ...metaToStrings(meta()), size: 'abc' })?.size).toBe(0);
    expect(metaFromStrings({ ...metaToStrings(meta()), size: 'Infinity' })?.size).toBe(0);
  });
});

describe('MemoryShareStore', () => {
  it('stores, returns copies, and deletes records', async () => {
    const store = new MemoryShareStore();
    const original = meta();
    await store.put('id1', '{"v":1}', original);
    original.size = 999; // mutating the caller's object must not leak in

    const first = await store.get('id1');
    expect(first).toEqual({ envelope: '{"v":1}', meta: meta() });
    if (first) first.meta.size = 1;
    expect((await store.get('id1'))?.meta.size).toBe(42);

    await store.delete('id1');
    expect(await store.get('id1')).toBeNull();
  });

  it('returns null for an unknown id', async () => {
    expect(await new MemoryShareStore().get('missing')).toBeNull();
  });

  it('sweeps only records past expiry plus the tombstone window', async () => {
    const store = new MemoryShareStore();
    const expiresAt = '2026-01-08T00:00:00.000Z';
    const expiry = Date.parse(expiresAt);
    await store.put('old', 'x', meta({ expiresAt }));
    await store.put('fresh', 'y', meta({ expiresAt: '2026-03-01T00:00:00.000Z' }));

    // Expired but still inside the tombstone window: kept (answers 410).
    expect(await store.sweepExpired(expiry + SHARE_TOMBSTONE_MS - 1)).toBe(0);
    expect(await store.get('old')).not.toBeNull();

    expect(await store.sweepExpired(expiry + SHARE_TOMBSTONE_MS)).toBe(1);
    expect(await store.get('old')).toBeNull();
    expect(await store.get('fresh')).not.toBeNull();
  });
});

function fakeBucket() {
  const objects = new Map<string, { value: string; customMetadata?: Record<string, string> }>();
  const calls: { put: unknown[][]; delete: string[] } = { put: [], delete: [] };
  const bucket: R2BucketLike = {
    async put(key, value, options) {
      calls.put.push([key, value, options]);
      objects.set(key, { value, customMetadata: options.customMetadata });
    },
    async get(key) {
      const object = objects.get(key);
      if (!object) return null;
      return { text: async () => object.value, customMetadata: object.customMetadata };
    },
    async delete(key) {
      calls.delete.push(key);
      objects.delete(key);
    },
  };
  return { bucket, objects, calls };
}

describe('R2ShareStore', () => {
  it('writes under the shares/ prefix with string metadata and a JSON content type', async () => {
    const { bucket, calls } = fakeBucket();
    const store = new R2ShareStore(bucket);
    await store.put('abc', '{"e":1}', meta({ blocked: true }));
    expect(calls.put).toEqual([
      [
        'shares/abc',
        '{"e":1}',
        {
          customMetadata: { ...metaToStrings(meta()), blocked: 'true' },
          httpMetadata: { contentType: 'application/json' },
        },
      ],
    ]);
    expect(await store.get('abc')).toEqual({ envelope: '{"e":1}', meta: meta({ blocked: true }) });
  });

  it('returns null for a missing object', async () => {
    const { bucket } = fakeBucket();
    expect(await new R2ShareStore(bucket).get('nope')).toBeNull();
  });

  it('never serves an object whose metadata is missing or malformed', async () => {
    const { bucket, objects } = fakeBucket();
    objects.set('shares/nometa', { value: 'x' });
    objects.set('shares/bad', {
      value: 'y',
      customMetadata: { ...metaToStrings(meta()), deleteTokenHash: 'short' },
    });
    const store = new R2ShareStore(bucket);
    expect(await store.get('nometa')).toBeNull();
    expect(await store.get('bad')).toBeNull();
  });

  it('deletes the prefixed key', async () => {
    const { bucket, calls } = fakeBucket();
    const store = new R2ShareStore(bucket);
    await store.put('gone', 'x', meta());
    await store.delete('gone');
    expect(calls.delete).toEqual(['shares/gone']);
    expect(await store.get('gone')).toBeNull();
  });
});
