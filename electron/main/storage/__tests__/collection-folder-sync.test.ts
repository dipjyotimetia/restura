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

  it('auto-merges a clean conflict copy and archives it outside the synced folder', async () => {
    await open(true);
    await fsp.writeFile(path.join(dir, 'get.yml'), request('https://a.test', 'X-Local'));
    const copy = path.join(dir, 'get 2.yml');
    await fsp.writeFile(copy, request('https://b.test'));
    fire('add', copy);
    await vi.waitFor(async () => {
      await expect(fsp.stat(copy)).rejects.toThrow();
    });
    const merged = await fsp.readFile(path.join(dir, 'get.yml'), 'utf8');
    expect({
      url: merged.includes('https://b.test'),
      localHeader: merged.includes('X-Local'),
      archived: (await fsp.readdir(path.join(h.userData, 'sync-conflicts'), { recursive: true }))
        .length,
    }).toMatchInlineSnapshot(`
      {
        "archived": 2,
        "localHeader": true,
        "url": true,
      }
    `);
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
