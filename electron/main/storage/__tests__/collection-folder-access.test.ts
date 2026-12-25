// @vitest-environment node
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ home: '/tmp/restura-no-such-dir' }));
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => h.home) },
  dialog: {},
  ipcMain: { handle: vi.fn() },
  shell: {},
}));

import { folderProblem, saveErrorText } from '../collection-folder-access';
import { grantCollectionRoot, resetGrantedCollectionRootsForTests } from '../file-operations';

describe('folderProblem', () => {
  let base: string;
  beforeEach(async () => {
    base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'folder-access-')));
    h.home = path.join(base, 'home');
    await fsp.mkdir(path.join(h.home, 'shop'), { recursive: true });
    resetGrantedCollectionRootsForTests();
  });
  afterEach(() => fsp.rm(base, { recursive: true, force: true }));

  it('has nothing to say about a folder that can be used', async () => {
    expect(await folderProblem(path.join(h.home, 'shop'))).toBeUndefined();
    expect(await folderProblem(path.join(h.home, 'new'), { mayCreate: true })).toBeUndefined();
  });

  it('tells a missing folder from one that is not allowed', async () => {
    expect(await folderProblem(path.join(h.home, 'gone'))).toMatchObject({
      missing: true,
      error: expect.stringContaining('is missing'),
    });
    // Outside the home folder nothing is said about what exists.
    const outside = await folderProblem(path.join(base, 'elsewhere'));
    expect(outside?.missing).toBeUndefined();
    expect(outside?.error).toContain('Browse');
  });

  it('knows a folder that was chosen with Browse and is gone, as on a drive that was removed', async () => {
    const drive = path.join(base, 'drive');
    await fsp.mkdir(drive);
    expect(await grantCollectionRoot(drive)).toBe(true);
    expect(await folderProblem(drive)).toBeUndefined();
    await fsp.rm(drive, { recursive: true });
    expect(await folderProblem(drive)).toMatchObject({ missing: true });
  });

  it('does not take the empty place where a drive was connected for the collection', async () => {
    const shop = path.join(h.home, 'shop');
    expect(await folderProblem(shop, { hadFiles: true })).toMatchObject({
      missing: true,
      error: expect.stringContaining('is empty now'),
    });
    await fsp.writeFile(path.join(shop, 'opencollection.yml'), '');
    expect(await folderProblem(shop, { hadFiles: true })).toBeUndefined();
  });

  it('refuses a link that leads out of the allowed folders', async () => {
    await fsp.symlink(base, path.join(h.home, 'link'));
    const problem = await folderProblem(path.join(h.home, 'link'));
    expect(problem).toEqual({ error: expect.stringContaining('can’t open this path') });
  });
});

describe('saveErrorText', () => {
  it('says what stopped the save, not the system call', () => {
    const error = Object.assign(new Error("EROFS: read-only file system, open '/x'"), {
      code: 'EROFS',
    });
    expect(saveErrorText(error)).toBe('Nothing was saved: the folder is read-only.');
    expect(saveErrorText(new Error('Refusing to overwrite'))).toBe('Error: Refusing to overwrite');
    expect(saveErrorText(undefined)).toBe('undefined');
  });
});
