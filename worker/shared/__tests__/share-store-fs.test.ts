import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SHARE_TOMBSTONE_MS } from '@shared/share/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ShareMeta } from '../../adapters';
import { FsShareStore } from '../share-store-fs';

const HOUR = 60 * 60 * 1000;

function meta(overrides: Partial<ShareMeta> = {}): ShareMeta {
  return {
    size: 7,
    createdAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-01-08T00:00:00.000Z',
    deleteTokenHash: 'b'.repeat(64),
    ...overrides,
  };
}

describe('FsShareStore', () => {
  let root: string;
  let dir: string;
  let store: FsShareStore;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'share-store-fs-'));
    dir = path.join(root, 'shares');
    store = new FsShareStore(dir);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('creates the directory and round-trips a share', async () => {
    await store.put('abc_1-2', '{"env":1}', meta({ blocked: true }));
    expect(await store.get('abc_1-2')).toEqual({
      envelope: '{"env":1}',
      meta: meta({ blocked: true }),
    });
    expect((await fs.readdir(dir)).sort()).toEqual(['abc_1-2.json', 'abc_1-2.meta.json']);
  });

  it('refuses to overwrite an existing share', async () => {
    await store.put('dup', 'one', meta());
    await expect(store.put('dup', 'two', meta())).rejects.toMatchObject({ code: 'EEXIST' });
    expect((await store.get('dup'))?.envelope).toBe('one');
  });

  it.each(['../escape', 'a/b', '', 'x'.repeat(129), 'dot.dot'])(
    'rejects unsafe id %j on every operation',
    async (id) => {
      await expect(store.put(id, 'x', meta())).rejects.toThrow('Invalid share id');
      await expect(store.get(id)).rejects.toThrow('Invalid share id');
      await expect(store.delete(id)).rejects.toThrow('Invalid share id');
    }
  );

  it('returns null when the share does not exist', async () => {
    expect(await store.get('missing')).toBeNull();
  });

  it('returns null for corrupt (non-JSON) metadata', async () => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'c.json'), 'body');
    await fs.writeFile(path.join(dir, 'c.meta.json'), '{not json');
    expect(await store.get('c')).toBeNull();
  });

  it('returns null for structurally invalid metadata', async () => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'v.json'), 'body');
    await fs.writeFile(path.join(dir, 'v.meta.json'), JSON.stringify({ size: 1 }));
    expect(await store.get('v')).toBeNull();
  });

  it('returns null when metadata exists but the body is gone', async () => {
    await store.put('nobody', 'body', meta());
    await fs.rm(path.join(dir, 'nobody.json'));
    expect(await store.get('nobody')).toBeNull();
  });

  it('rethrows unexpected read errors for metadata and body', async () => {
    await fs.mkdir(path.join(dir, 'm.meta.json'), { recursive: true });
    await expect(store.get('m')).rejects.toMatchObject({ code: 'EISDIR' });

    await fs.writeFile(path.join(dir, 'b.meta.json'), JSON.stringify(meta()));
    await fs.mkdir(path.join(dir, 'b.json'));
    await expect(store.get('b')).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('delete removes both files and tolerates missing ones', async () => {
    await store.put('del', 'x', meta());
    await store.delete('del');
    expect(await fs.readdir(dir)).toEqual([]);
    await expect(store.delete('del')).resolves.toBeUndefined();
  });

  describe('sweepExpired', () => {
    it('returns 0 when the directory does not exist', async () => {
      expect(await store.sweepExpired(Date.now())).toBe(0);
    });

    it('removes shares past expiry plus tombstone and keeps the rest', async () => {
      const expiresAt = '2026-01-08T00:00:00.000Z';
      const expiry = Date.parse(expiresAt);
      await store.put('old', 'x', meta({ expiresAt }));
      await store.put('fresh', 'y', meta({ expiresAt: '2027-01-01T00:00:00.000Z' }));

      expect(await store.sweepExpired(expiry + SHARE_TOMBSTONE_MS - 1)).toBe(0);
      expect(await store.sweepExpired(expiry + SHARE_TOMBSTONE_MS)).toBe(1);
      expect(await store.get('old')).toBeNull();
      expect(await store.get('fresh')).not.toBeNull();
    });

    it('removes entries whose metadata is invalid', async () => {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'bad.json'), 'body');
      await fs.writeFile(path.join(dir, 'bad.meta.json'), JSON.stringify({ nope: true }));
      expect(await store.sweepExpired(0)).toBe(1);
      expect(await fs.readdir(dir)).toEqual([]);
    });

    it('removes orphan bodies only once they are older than an hour', async () => {
      await fs.mkdir(dir, { recursive: true });
      const orphan = path.join(dir, 'orphan.json');
      await fs.writeFile(orphan, 'body');
      const { mtimeMs } = await fs.stat(orphan);

      expect(await store.sweepExpired(mtimeMs + HOUR - 1000)).toBe(0);
      await expect(fs.stat(orphan)).resolves.toBeDefined();

      expect(await store.sweepExpired(mtimeMs + HOUR + 1000)).toBe(1);
      await expect(fs.stat(orphan)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('leaves unrelated and unsafe file names alone', async () => {
      await fs.mkdir(dir, { recursive: true });
      const names = ['README.txt', 'bad.id.json', 'bad.id.meta.json'];
      for (const name of names) await fs.writeFile(path.join(dir, name), '{}');
      expect(await store.sweepExpired(Date.now() + 365 * 24 * HOUR)).toBe(0);
      expect((await fs.readdir(dir)).sort()).toEqual([...names].sort());
    });

    it('leaves unreadable entries for the operator', async () => {
      await fs.mkdir(path.join(dir, 'weird.meta.json'), { recursive: true });
      expect(await store.sweepExpired(Date.now())).toBe(0);
      await expect(fs.stat(path.join(dir, 'weird.meta.json'))).resolves.toBeDefined();
    });
  });
});
