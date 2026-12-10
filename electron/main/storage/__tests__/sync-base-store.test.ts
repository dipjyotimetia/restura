import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSyncBaseStore } from '../sync-base-store';

const parse = (_rel: string, raw: string): unknown => ({ raw });

describe('sync base store', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sync-base-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('records sha256 + parsed content per file and survives a new instance', async () => {
    const store = createSyncBaseStore({ rootDir: root, parse });
    await store.record('/c/dir', { 'a.yml': 'one', 'b/c.yml': 'two' });
    expect(await store.get('/c/dir', 'a.yml')).toMatchInlineSnapshot(`
      {
        "document": {
          "raw": "one",
        },
        "sha256": "7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed",
      }
    `);

    const reopened = createSyncBaseStore({ rootDir: root, parse });
    expect((await reopened.get('/c/dir', 'b/c.yml'))?.document).toEqual({ raw: 'two' });
    // Keyed by collection directory: another collection does not see it.
    expect(await reopened.get('/c/other', 'a.yml')).toBeUndefined();
  });

  it('updates and deletes single files', async () => {
    const store = createSyncBaseStore({ rootDir: root, parse });
    await store.record('/c/dir', { 'a.yml': 'one' });
    await store.record('/c/dir', { 'a.yml': 'uno', 'gone.yml': null });
    expect((await store.get('/c/dir', 'a.yml'))?.document).toEqual({ raw: 'uno' });
    expect(await store.get('/c/dir', 'gone.yml')).toBeUndefined();
  });

  it('bounds size: oversized content keeps only its hash', async () => {
    const store = createSyncBaseStore({ rootDir: root, parse, maxBytesPerCollection: 20 });
    await store.record('/c/dir', { 'small.yml': 'tiny', 'big.yml': 'x'.repeat(64) });
    expect(await store.get('/c/dir', 'small.yml')).toHaveProperty('document');
    expect(await store.get('/c/dir', 'big.yml')).not.toHaveProperty('document');
  });

  it('evicts the least recently written collection past the cap', async () => {
    const store = createSyncBaseStore({ rootDir: root, parse, maxCollections: 2 });
    await store.record('/c/1', { 'a.yml': '1' });
    await store.record('/c/2', { 'a.yml': '2' });
    await store.record('/c/3', { 'a.yml': '3' });
    expect(await readdir(root)).toHaveLength(2);
    expect(
      await createSyncBaseStore({ rootDir: root, parse }).get('/c/1', 'a.yml')
    ).toBeUndefined();
  });

  it('forget removes the collection snapshot from disk', async () => {
    const store = createSyncBaseStore({ rootDir: root, parse });
    await store.record('/c/dir', { 'a.yml': 'one' });
    await store.forget('/c/dir');
    expect(await readdir(root)).toEqual([]);
    expect(await store.get('/c/dir', 'a.yml')).toBeUndefined();
  });
});
