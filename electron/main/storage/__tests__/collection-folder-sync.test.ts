// @vitest-environment node
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  userData: '/tmp/x',
  handle: vi.fn(),
  watchers: [] as Array<{ listeners: Map<string, (filePath: string) => void> }>,
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn((name: string) => (name === 'userData' ? h.userData : '/nonexistent')) },
  dialog: {},
  ipcMain: { handle: h.handle },
  shell: {},
}));

vi.mock('chokidar', () => ({
  default: {
    watch: vi.fn(() => {
      const listeners = new Map<string, (filePath: string) => void>();
      const w = {
        listeners,
        close: vi.fn(async () => undefined),
        on(event: string, cb: (filePath: string) => void) {
          listeners.set(event, cb);
          return w;
        },
      };
      h.watchers.push(w);
      return w;
    }),
  },
}));

import { EVENT, IPC } from '../../../shared/channels';
import { setCollectionSyncGate } from '../../sync/collection-sync-gate';
import { cleanupCollectionWatchers, registerCollectionManagerIPC } from '../collection-manager';
import { resetGrantedCollectionRootsForTests } from '../file-operations';

const owner = {
  id: 7,
  isDestroyed: () => false,
  on: vi.fn(),
  once: vi.fn(),
  send: vi.fn(),
};
const event = {
  sender: owner,
  senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
};

function call<T = { success: boolean }>(channel: string, ...args: unknown[]): Promise<T> {
  const entry = h.handle.mock.calls.find(([c]) => c === channel);
  return (entry?.[1] as (e: unknown, ...a: unknown[]) => Promise<T>)(event, ...args);
}

const request = (url: string, extraHeader?: string) =>
  [
    'info:',
    '  type: http',
    '  name: Users',
    'http:',
    '  method: GET',
    `  url: ${url}`,
    '  headers:',
    '    - name: X-A',
    '      value: "1"',
    ...(extraHeader ? [`    - name: ${extraHeader}`, '      value: "2"'] : []),
    '',
  ].join('\n');

describe('folder sync in the collection manager', () => {
  let base: string;
  let dir: string;

  async function open(enabled: boolean) {
    await fsp.writeFile(
      path.join(dir, 'opencollection.yml'),
      'opencollection: "1.0.0"\ninfo:\n  name: Root\n'
    );
    await fsp.writeFile(path.join(dir, 'get.yml'), request('https://a.test'));
    expect(await call(IPC.collection.loadDirectory, dir)).toMatchObject({ success: true });
    expect((await call(IPC.collection.watch, dir)).success).toBe(true);
    if (enabled) expect((await call(IPC.collection.setFolderSync, [dir, true])).success).toBe(true);
  }

  const fire = (type: string, file: string) => h.watchers.at(-1)?.listeners.get(type)?.(file);
  const syncEvents = () =>
    owner.send.mock.calls.filter(([c]) => c === EVENT.collectionSyncConflicts);

  beforeEach(async () => {
    base = await fsp.realpath(await fsp.mkdtemp(path.join('/tmp', 'folder-sync-')));
    h.userData = base;
    dir = path.join(base, 'col');
    await fsp.mkdir(dir);
    h.watchers.length = 0;
    h.handle.mockClear();
    owner.send.mockClear();
    resetGrantedCollectionRootsForTests();
    // Main's sync gate (opt-in + kill switch), as the renderer pushes it.
    setCollectionSyncGate({ optIn: true, flag: true });
    registerCollectionManagerIPC(() => null);
  });

  afterEach(async () => {
    cleanupCollectionWatchers();
    resetGrantedCollectionRootsForTests();
    await fsp.rm(base, { recursive: true, force: true });
  });

  it('gate off: a conflict copy is left alone and no base snapshot is written', async () => {
    await open(false);
    const copy = path.join(dir, 'get (conflicted copy 2026-12-09).yml');
    await fsp.writeFile(copy, request('https://b.test'));
    fire('add', copy);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await fsp.readFile(copy, 'utf8')).toContain('https://b.test');
    expect(syncEvents()).toHaveLength(0);
    await expect(fsp.stat(path.join(h.userData, 'sync-base'))).rejects.toThrow();
  });

  describe("main's collection sync gate", () => {
    const OFF = /Collection sync is turned off/;

    it('closed: enable and merge-external are refused; turning off still works', async () => {
      setCollectionSyncGate({ optIn: false, flag: true });
      await open(false);
      await expect(call(IPC.collection.setFolderSync, [dir, true])).resolves.toMatchObject({
        success: false,
        error: expect.stringMatching(OFF),
      });
      await expect(
        call(IPC.collection.mergeExternal, [{ id: 'c', name: 'n', items: [] }, dir])
      ).resolves.toMatchObject({ success: false, error: expect.stringMatching(OFF) });
      await expect(call(IPC.collection.setFolderSync, [dir, false])).resolves.toMatchObject({
        success: true,
      });
      await expect(fsp.stat(path.join(h.userData, 'sync-base'))).rejects.toThrow();
    });

    it('the kill switch alone closes it, even when opted in', async () => {
      setCollectionSyncGate({ optIn: true, flag: false });
      await open(false);
      await expect(call(IPC.collection.setFolderSync, [dir, true])).resolves.toMatchObject({
        success: false,
        error: expect.stringMatching(OFF),
      });
    });

    it('closing at runtime turns folder sync off like disabling it does', async () => {
      await open(true);
      setCollectionSyncGate({ optIn: true, flag: false });
      await vi.waitFor(async () =>
        expect(
          await call(IPC.collection.mergeExternal, [{ id: 'c', name: 'n', items: [] }, dir])
        ).toMatchObject({ success: false })
      );
      // A conflict copy is now left alone, as with folder sync off.
      const copy = path.join(dir, 'get.sync-conflict-20261209-123456-ABCDEFG.yml');
      await fsp.writeFile(copy, request('https://remote.test'));
      fire('add', copy);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await fsp.readFile(copy, 'utf8')).toContain('https://remote.test');
      expect(syncEvents()).toHaveLength(0);
      // Reopened: a later enable starts from disk again (the base was forgotten).
      setCollectionSyncGate({ optIn: true, flag: true });
      await expect(call(IPC.collection.setFolderSync, [dir, true, true])).resolves.toMatchObject({
        success: true,
      });
    });
  });

  it('an iCloud-style " 2" file next to an unmanaged original is an ordinary file', async () => {
    await open(true);
    const copy = path.join(dir, 'get 2.yml');
    await fsp.writeFile(copy, request('https://b.test'));
    fire('add', copy);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await fsp.readFile(copy, 'utf8')).toContain('https://b.test');
    expect(await fsp.readFile(path.join(dir, 'get.yml'), 'utf8')).toContain('https://a.test');
    expect(syncEvents()).toHaveLength(0);
  });

  it('surfaces a structured conflict and deletes the copy only after the user resolves', async () => {
    await open(true);
    await fsp.writeFile(path.join(dir, 'get.yml'), request('https://local.test'));
    const copy = path.join(dir, 'get.sync-conflict-20261209-123456-ABCDEFG.yml');
    await fsp.writeFile(copy, request('https://remote.test'));
    fire('add', copy);
    await vi.waitFor(() => expect(syncEvents()).toHaveLength(1));
    const payload = syncEvents()[0]?.[1] as {
      conflicts: Array<{
        id: string;
        path: string;
        strategy: string;
        structured: { conflicts: unknown[] };
      }>;
    };
    const [conflict] = payload.conflicts;
    expect({
      path: conflict?.path,
      strategy: conflict?.strategy,
      conflicts: conflict?.structured.conflicts.length,
    }).toMatchInlineSnapshot(`
      {
        "conflicts": 1,
        "path": "get.yml",
        "strategy": "structured",
      }
    `);
    // Still there: nothing is deleted before the user decides.
    expect(await fsp.readFile(copy, 'utf8')).toContain('remote.test');

    const resolved = await call<{ success: boolean; remaining: number }>(
      IPC.collection.resolveSyncConflict,
      [dir, { conflictId: conflict?.id, kind: 'choice', choice: 'incoming' }]
    );
    expect(resolved).toEqual({ success: true, remaining: 0 });
    expect(await fsp.readFile(path.join(dir, 'get.yml'), 'utf8')).toContain('remote.test');
    await expect(fsp.stat(copy)).rejects.toThrow();
  });

  it('ignores iCloud placeholders and partial downloads', async () => {
    await open(true);
    owner.send.mockClear();
    fire('add', path.join(dir, 'get.yml.part'));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(owner.send).not.toHaveBeenCalled();
  });
});
