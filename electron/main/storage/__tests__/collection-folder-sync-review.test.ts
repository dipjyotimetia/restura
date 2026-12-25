// @vitest-environment node
/**
 * Review round 1 (ADR 0047 phase 1): every local edit goes through Restura's
 * real save path (the saveDirectory IPC), never fsp.writeFile, so the base
 * snapshot is exercised the way the app does it.
 */
import { createHash } from 'node:crypto';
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

const owner = { id: 7, isDestroyed: () => false, on: vi.fn(), once: vi.fn(), send: vi.fn() };
const event = {
  sender: owner,
  senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
};

// biome-ignore lint/suspicious/noExplicitAny: IPC results are loosely typed in tests
function call(channel: string, ...args: unknown[]): Promise<any> {
  const entry = h.handle.mock.calls.find(([c]) => c === channel);
  return (entry?.[1] as (e: unknown, ...a: unknown[]) => Promise<unknown>)(event, ...args);
}

const ROOT = 'opencollection: "1.0.0"\ninfo:\n  name: Root\n';
const REQUEST = [
  'info:',
  '  type: http',
  '  name: Users',
  'http:',
  '  method: GET',
  '  url: https://t0.test/users',
  '',
].join('\n');

type Json = Record<string, unknown>;
/** The first request, detached from its OpenCollection provenance bag so an edit serializes. */
function firstRequest(collection: Json): Json {
  const item = (collection.items as Json[]).find((candidate) => candidate.request) as Json;
  const request = item.request as Json;
  delete item._oc;
  delete request._oc;
  return request;
}

const sha = (raw: string) => createHash('sha256').update(raw).digest('hex');

describe('folder sync review round 1 (real save path)', () => {
  let base: string;
  let dir: string;
  let file: string;

  const fire = (type: string, p: string) => h.watchers.at(-1)?.listeners.get(type)?.(p);
  const syncEvents = () =>
    owner.send.mock.calls.filter(([c]) => c === EVENT.collectionSyncConflicts);
  const fileEvents = () => owner.send.mock.calls.filter(([c]) => c === EVENT.collectionFileChanged);
  const disk = () => fsp.readFile(file, 'utf8');
  const archived = async () =>
    (
      await fsp.readdir(path.join(base, 'sync-conflicts'), { recursive: true }).catch(() => [])
    ).filter((entry) => /\.ya?ml$/.test(entry)).length;

  /** Load, normalise through the real save path, reload: the T0 the renderer holds. */
  async function openT0(options: { enable?: boolean; beforeEnable?: () => Promise<void> } = {}) {
    await fsp.writeFile(path.join(dir, 'opencollection.yml'), ROOT);
    await fsp.writeFile(path.join(dir, 'users.yml'), REQUEST);
    const first = await call(IPC.collection.loadDirectory, dir);
    expect(await call(IPC.collection.saveDirectory, [first.collection, dir])).toMatchObject({
      success: true,
    });
    const loaded = await call(IPC.collection.loadDirectory, dir);
    expect(loaded.success).toBe(true);
    const names = (await fsp.readdir(dir)).filter(
      (n) => /\.ya?ml$/.test(n) && !n.startsWith('opencollection')
    );
    file = path.join(dir, names[0] as string);
    expect((await call(IPC.collection.watch, dir)).success).toBe(true);
    await options.beforeEnable?.();
    if (options.enable !== false) {
      expect(await call(IPC.collection.setFolderSync, [dir, true, true])).toMatchObject({
        success: true,
      });
    }
    return loaded.collection as Json;
  }

  async function saveWith(collection: Json, edit: (request: Json) => void) {
    const next = structuredClone(collection);
    edit(firstRequest(next));
    expect(await call(IPC.collection.saveDirectory, [next, dir])).toMatchObject({
      success: true,
    });
    return next;
  }

  const copyOf = (text: string, edits: Array<[string, string]>) =>
    edits.reduce((acc, [from, to]) => acc.replace(from, to), text);

  beforeEach(async () => {
    base = await fsp.realpath(await fsp.mkdtemp(path.join('/tmp', 'folder-sync-r1-')));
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

  it('save-then-copy: a remote edit of the same field after a local save goes to the resolver', async () => {
    const t0 = await openT0();
    const t0Text = await disk();
    await saveWith(t0, (r) => {
      r.url = 'https://local-edit.test/users';
    });
    const copy = path.join(
      dir,
      `${path.parse(file).name} (conflicted copy 2026-12-09)${path.parse(file).ext}`
    );
    await fsp.writeFile(
      copy,
      copyOf(t0Text, [['https://t0.test/users', 'https://remote-edit.test/users']])
    );
    fire('add', copy);
    await vi.waitFor(() => expect(syncEvents()).toHaveLength(1));
    expect(await disk()).toContain('local-edit.test');
    expect(await fsp.readFile(copy, 'utf8')).toContain('remote-edit.test');
  });

  it('save-then-copy: edits to different fields combine and both originals are archived', async () => {
    const t0 = await openT0();
    const t0Text = await disk();
    await saveWith(t0, (r) => {
      r.url = 'https://local-edit.test/users';
    });
    const copy = path.join(
      dir,
      `${path.parse(file).name}.sync-conflict-20261209-123456-ABCDEFG${path.parse(file).ext}`
    );
    await fsp.writeFile(copy, copyOf(t0Text, [['"GET"', '"POST"']]));
    fire('add', copy);
    // Removing the copy is the last step: the merged file and both archives come before it.
    await vi.waitFor(() => expect(fsp.access(copy)).rejects.toThrow());
    expect(await disk()).toContain('POST');
    expect({
      local: (await disk()).includes('local-edit.test'),
      copyGone: await fsp.stat(copy).then(
        () => false,
        () => true
      ),
      archived: await archived(),
      resolver: syncEvents().length,
    }).toMatchInlineSnapshot(`
      {
        "archived": 2,
        "copyGone": true,
        "local": true,
        "resolver": 0,
      }
    `);
  });

  it('first enable with a pre-existing copy always goes to the resolver', async () => {
    let copy = '';
    await openT0({
      beforeEnable: async () => {
        copy = path.join(
          dir,
          `${path.parse(file).name} (conflicted copy 2026-12-09)${path.parse(file).ext}`
        );
        await fsp.writeFile(copy, copyOf(await disk(), [['"GET"', '"POST"']]));
      },
    });
    await vi.waitFor(() => expect(syncEvents()).toHaveLength(1));
    expect(await disk()).toContain('"GET"');
    expect(await fsp.readFile(copy, 'utf8')).toContain('POST');
  });

  it('numbered and hostname-like files are never destroyed: managed ones are ordinary, others go to the resolver only', async () => {
    await openT0();
    const { name, ext } = path.parse(file);
    const numbered = path.join(dir, `${name} 2${ext}`);
    const hostname = path.join(dir, `${name}-OAUTH2${ext}`);
    // Restura-managed real requests (listed in the manifest).
    const manifestPath = path.join(dir, '.restura-managed-files.json');
    const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8')) as { files: string[] };
    manifest.files.push(path.basename(numbered), path.basename(hostname));
    await fsp.writeFile(manifestPath, JSON.stringify(manifest));
    for (const p of [numbered, hostname]) {
      await fsp.writeFile(p, REQUEST.replace('Users', 'Other'));
      fire('add', p);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    // Unmanaged look-alikes: low confidence, so never auto-merged.
    const unmanaged = path.join(dir, `${name} 3${ext}`);
    await fsp.writeFile(unmanaged, REQUEST.replace('"GET"', '"PUT"').replace('GET', 'PUT'));
    fire('add', unmanaged);
    await vi.waitFor(() => expect(syncEvents()).toHaveLength(1));
    expect({
      original: (await disk()).includes('t0.test') && (await disk()).includes('GET'),
      numbered: (await fsp.readFile(numbered, 'utf8')).includes('Other'),
      hostname: (await fsp.readFile(hostname, 'utf8')).includes('Other'),
      unmanagedKept: (await fsp.readFile(unmanaged, 'utf8')).includes('PUT'),
      // Not swallowed: the renderer still hears about the managed files.
      added: fileEvents().filter(([, p]) => (p as { type: string }).type === 'added').length,
    }).toMatchInlineSnapshot(`
      {
        "added": 2,
        "hostname": true,
        "numbered": true,
        "original": true,
        "unmanagedKept": true,
      }
    `);
  });

  it('a copy whose original is missing is an ordinary file event', async () => {
    await openT0();
    const orphan = path.join(dir, 'orphan (conflicted copy 2026-12-09).yml');
    await fsp.writeFile(orphan, REQUEST);
    fire('add', orphan);
    await vi.waitFor(() => expect(fileEvents().length).toBeGreaterThan(0));
    expect(syncEvents()).toHaveLength(0);
  });

  it('dirty renderer + auto-merge: mergeExternal keeps both edits in memory and writes nothing', async () => {
    const t0 = await openT0();
    const t0Text = await disk();
    const copy = path.join(
      dir,
      `${path.parse(file).name} (conflicted copy 2026-12-09)${path.parse(file).ext}`
    );
    // Remote changed the method; local did not save yet.
    await fsp.writeFile(copy, copyOf(t0Text, [['"GET"', '"POST"']]));
    fire('add', copy);
    await vi.waitFor(() => expect(fsp.access(copy)).rejects.toThrow());
    expect(await disk()).toContain('POST');
    const afterMerge = await disk();

    const dirty = structuredClone(t0);
    firstRequest(dirty).url = 'https://unsaved.test/users';
    const result = await call(IPC.collection.mergeExternal, [dirty, dir]);
    expect(result).toMatchObject({ success: true, status: 'merged' });
    const merged = firstRequest(result.collection as Json);
    expect({ url: merged.url, method: merged.method }).toMatchInlineSnapshot(`
      {
        "method": "POST",
        "url": "https://unsaved.test/users",
      }
    `);
    // Unsaved edits are not persisted, and the merge on disk is not reverted.
    expect(await disk()).toBe(afterMerge);
  });

  it('mergeExternal knows an item by its file, whatever a person named the file', async () => {
    await fsp.mkdir(path.join(dir, 'hand'));
    await fsp.writeFile(path.join(dir, 'opencollection.yaml'), ROOT);
    await fsp.writeFile(path.join(dir, 'hand', '01-users.yml'), `${REQUEST}docs: Ask Ann.\n`);
    await fsp.writeFile(path.join(dir, 'orders.yml'), REQUEST.replace('Users', 'Orders'));
    const loaded = await call(IPC.collection.loadDirectory, dir);
    await call(IPC.collection.watch, dir);
    await call(IPC.collection.setFolderSync, [dir, true, true]);
    await call(IPC.collection.loadDirectory, dir);

    // A pull changes the method and adds a request; the URL was edited here and not saved.
    const theirs = `${REQUEST}docs: Ask Ann.\n`.replace('GET', 'POST');
    await fsp.writeFile(path.join(dir, 'hand', '01-users.yml'), theirs);
    await fsp.writeFile(path.join(dir, 'new.yml'), REQUEST.replace('Users', 'New'));
    const dirty = structuredClone(loaded.collection as Json);
    const folder = (dirty.items as Json[]).find((item) => item.name === 'hand') as Json;
    folder._ocStale = true;
    delete (folder._oc as Json).items;
    firstRequest({ items: folder.items }).url = 'https://unsaved.test/users';
    const result = await call(IPC.collection.mergeExternal, [dirty, dir, loaded.itemFiles]);

    expect(result).toMatchObject({ success: true, status: 'merged' });
    const { items } = result.collection as { items: Json[] };
    expect(items.map((item) => item.name).sort()).toEqual(['New', 'Orders', 'hand']);
    const [users] = (items.find((item) => item.name === 'hand') as { items: Json[] }).items;
    expect(users?.request).toMatchObject({ method: 'POST', url: 'https://unsaved.test/users' });
    expect(users?._oc).toMatchObject({ docs: 'Ask Ann.' });
    expect(Object.values(result.itemFiles as Json).sort()).toEqual([
      'hand/01-users.yml',
      'hand/_folder.yaml',
      'new.yml',
      'orders.yml',
    ]);
  });

  it('mergeExternal reports overlapping edits instead of writing', async () => {
    const t0 = await openT0();
    const before = await disk();
    await fsp.writeFile(
      file,
      before.replace('https://t0.test/users', 'https://external.test/users')
    );
    const dirty = structuredClone(t0);
    firstRequest(dirty).url = 'https://unsaved.test/users';
    const result = await call(IPC.collection.mergeExternal, [dirty, dir]);
    expect(result).toMatchObject({ success: true, status: 'conflicts' });
    expect(await disk()).toContain('external.test');
  });

  it('resolve re-raises when the original changed since detection, and archives the copy on success', async () => {
    const t0 = await openT0();
    const t0Text = await disk();
    await saveWith(t0, (r) => {
      r.url = 'https://local-edit.test/users';
    });
    const copy = path.join(
      dir,
      `${path.parse(file).name} (conflicted copy 2026-12-09)${path.parse(file).ext}`
    );
    await fsp.writeFile(
      copy,
      copyOf(t0Text, [['https://t0.test/users', 'https://remote-edit.test/users']])
    );
    fire('add', copy);
    await vi.waitFor(() => expect(syncEvents()).toHaveLength(1));
    const id = (syncEvents()[0]?.[1] as { conflicts: Array<{ id: string }> }).conflicts[0]?.id;

    await saveWith(t0, (r) => {
      r.url = 'https://second-save.test/users';
    });
    const stale = await call(IPC.collection.resolveSyncConflict, [
      dir,
      { conflictId: id, kind: 'choice', choice: 'incoming' },
    ]);
    expect(stale.success).toBe(false);
    expect(await disk()).toContain('second-save.test');

    const latest = syncEvents().at(-1)?.[1] as { conflicts: Array<{ id: string }> };
    const ok = await call(IPC.collection.resolveSyncConflict, [
      dir,
      { conflictId: latest.conflicts[0]?.id, kind: 'choice', choice: 'incoming' },
    ]);
    expect(ok).toMatchObject({ success: true, remaining: 0 });
    expect(await disk()).toContain('remote-edit.test');
    await expect(fsp.stat(copy)).rejects.toThrow();
    // Both the overwritten original and the copy are kept outside the folder.
    expect(await archived()).toBe(2);
  });

  it('rejects free-text content for a choice-only conflict', async () => {
    await openT0();
    const copy = path.join(
      dir,
      `${path.parse(file).name} (conflicted copy 2026-12-09)${path.parse(file).ext}`
    );
    await fsp.writeFile(copy, 'not: [valid');
    fire('add', copy);
    await vi.waitFor(() => expect(syncEvents()).toHaveLength(1));
    const conflict = (
      syncEvents()[0]?.[1] as { conflicts: Array<{ id: string; strategy: string }> }
    ).conflicts[0];
    expect(conflict?.strategy).toBe('choice-only');
    const result = await call(IPC.collection.resolveSyncConflict, [
      dir,
      { conflictId: conflict?.id, kind: 'content', content: REQUEST },
    ]);
    expect(result.success).toBe(false);
  });

  it('a gated load skips a conflict copy; with the gate off it loads as before', async () => {
    await openT0({ enable: false });
    const copy = path.join(
      dir,
      `${path.parse(file).name} (conflicted copy 2026-12-09)${path.parse(file).ext}`
    );
    await fsp.writeFile(copy, (await disk()).replace('"GET"', '"POST"'));
    const count = async () =>
      ((await call(IPC.collection.loadDirectory, dir)).collection.items as unknown[]).length;
    const off = await count();
    expect(await call(IPC.collection.setFolderSync, [dir, true, true])).toMatchObject({
      success: true,
    });
    expect({ off, on: await count() }).toMatchInlineSnapshot(`
      {
        "off": 2,
        "on": 1,
      }
    `);
  });

  it('stale base after restart: enabling on a clean collection refreshes the base from disk', async () => {
    await openT0({ enable: false });
    // An old snapshot from a previous session.
    const { createSyncBaseStore } = await import('../sync-base-store.js');
    const { parseSyncDocument } = await import('../folder-sync.js');
    const rel = path.basename(file);
    const stale = createSyncBaseStore({
      rootDir: path.join(base, 'sync-base'),
      parse: parseSyncDocument,
    });
    await stale.record(path.resolve(dir), { [rel]: REQUEST.replace('t0.test', 'old.test') });
    expect(await call(IPC.collection.setFolderSync, [dir, true, true])).toMatchObject({
      success: true,
    });
    const fresh = createSyncBaseStore({
      rootDir: path.join(base, 'sync-base'),
      parse: parseSyncDocument,
    });
    expect((await fresh.get(path.resolve(dir), rel))?.sha256).toBe(sha(await disk()));
  });

  // ---- Review round 2 ----

  it('r2-1: mergeExternal does not treat this renderer’s own save as an external change', async () => {
    const t0 = await openT0();
    await saveWith(t0, (r) => {
      r.url = 'https://saved.test/users';
    });
    // The user reverts to t0 without saving; an unrelated file changes externally.
    const dirty = structuredClone(t0);
    firstRequest(dirty).url = 'https://t0.test/users';
    const rootPath = path.join(dir, 'opencollection.yml');
    const root = await fsp.readFile(rootPath, 'utf8');
    await fsp.writeFile(rootPath, `${root}docs: "external note"\n`);
    const result = await call(IPC.collection.mergeExternal, [dirty, dir]);
    expect(result).toMatchObject({ success: true, status: 'merged' });
    expect(firstRequest(result.collection as Json).url).toBe('https://t0.test/users');
  });

  it('r2-3: a low-confidence copy can be kept as its own request (non-destructive)', async () => {
    await openT0();
    const { name, ext } = path.parse(file);
    const other = path.join(dir, `${name} 2${ext}`);
    await fsp.writeFile(other, REQUEST.replace('Users', 'Other'));
    fire('add', other);
    await vi.waitFor(() => expect(syncEvents()).toHaveLength(1));
    const id = (syncEvents()[0]?.[1] as { conflicts: Array<{ id: string }> }).conflicts[0]?.id;
    // Pending low-confidence copies are not hidden from a load.
    const pendingLoad = await call(IPC.collection.loadDirectory, dir);
    const kept = await call(IPC.collection.resolveSyncConflict, [
      dir,
      { conflictId: id, kind: 'keep-both' },
    ]);
    const manifest = JSON.parse(
      await fsp.readFile(path.join(dir, '.restura-managed-files.json'), 'utf8')
    ) as { files: string[] };
    const reloaded = await call(IPC.collection.loadDirectory, dir);
    expect({
      kept,
      pendingItems: (pendingLoad.collection.items as unknown[]).length,
      inManifest: manifest.files.includes(path.basename(other)),
      original: (await disk()).includes('t0.test'),
      other: (await fsp.readFile(other, 'utf8')).includes('Other'),
      items: (reloaded.collection.items as unknown[]).length,
      archived: await archived(),
    }).toMatchInlineSnapshot(`
      {
        "archived": 0,
        "inManifest": true,
        "items": 2,
        "kept": {
          "remaining": 0,
          "success": true,
        },
        "original": true,
        "other": true,
        "pendingItems": 2,
      }
    `);
  });

  it('r2-3: destructive resolution is refused once the copy has become a managed file', async () => {
    await openT0();
    const { name, ext } = path.parse(file);
    const other = path.join(dir, `${name} 2${ext}`);
    await fsp.writeFile(other, REQUEST.replace('Users', 'Other'));
    fire('add', other);
    await vi.waitFor(() => expect(syncEvents()).toHaveLength(1));
    const id = (syncEvents()[0]?.[1] as { conflicts: Array<{ id: string }> }).conflicts[0]?.id;
    const manifestPath = path.join(dir, '.restura-managed-files.json');
    const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8')) as { files: string[] };
    manifest.files.push(path.basename(other));
    await fsp.writeFile(manifestPath, JSON.stringify(manifest));
    const result = await call(IPC.collection.resolveSyncConflict, [
      dir,
      { conflictId: id, kind: 'choice', choice: 'local' },
    ]);
    expect(result.success).toBe(false);
    expect(await fsp.readFile(other, 'utf8')).toContain('Other');
  });

  it('r2 nit: with sync on, a save archives disk content changed externally before overwriting it', async () => {
    const t0 = await openT0();
    await fsp.writeFile(
      file,
      (await disk()).replace('https://t0.test/users', 'https://external.test/users')
    );
    // "Keep local": save the in-memory version over the external change.
    await saveWith(t0, (r) => {
      r.url = 'https://kept-local.test/users';
    });
    expect(await disk()).toContain('kept-local.test');
    const folder = path.join(base, 'sync-conflicts');
    const files = (await fsp.readdir(folder, { recursive: true })).filter((f) =>
      /\.ya?ml$/.test(f)
    );
    const contents = await Promise.all(
      files.map((f) => fsp.readFile(path.join(folder, f), 'utf8'))
    );
    expect(contents.some((c) => c.includes('external.test'))).toBe(true);
  });

  it('r2 nit: mergeExternal and resolveSyncConflict refuse a renderer that does not own the directory', async () => {
    const t0 = await openT0();
    const stranger = { ...owner, id: 99, send: vi.fn() };
    const as = (channel: string, ...args: unknown[]) => {
      const entry = h.handle.mock.calls.find(([c]) => c === channel);
      return (entry?.[1] as (e: unknown, ...a: unknown[]) => Promise<{ success: boolean }>)(
        { ...event, sender: stranger },
        ...args
      );
    };
    expect((await as(IPC.collection.mergeExternal, [t0, dir])).success).toBe(false);
    expect(
      (
        await as(IPC.collection.resolveSyncConflict, [
          dir,
          { conflictId: 'sync-x', kind: 'choice', choice: 'local' },
        ])
      ).success
    ).toBe(false);
  });

  it('r2 nit: enabling reports copies found so the renderer can reload with the gate on', async () => {
    let copy = '';
    await openT0({
      enable: false,
      beforeEnable: async () => undefined,
    });
    copy = path.join(
      dir,
      `${path.parse(file).name} (conflicted copy 2026-12-09)${path.parse(file).ext}`
    );
    await fsp.writeFile(copy, (await disk()).replace('"GET"', '"POST"'));
    expect(await call(IPC.collection.setFolderSync, [dir, true, true])).toMatchObject({
      success: true,
      copiesFound: 1,
    });
  });
});
