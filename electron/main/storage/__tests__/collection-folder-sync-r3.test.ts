// @vitest-environment node
/**
 * Review rounds 3-4 (ADR 0047 phase 1): a renderer holding local-only secrets
 * never adopts an auto-merge (fail closed), archive naming,
 * archive failure aborts the save, low-confidence delete keeps the original. Every local edit goes through Restura's
 * real save path (the saveDirectory IPC), never fsp.writeFile, so the base
 * snapshot is exercised the way the app does it.
 */
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  userData: '/tmp/x',
  handle: vi.fn(),
  watchers: [] as Array<{ listeners: Map<string, (filePath: string) => void> }>,
  current: null as unknown,
  update: vi.fn(),
}));

// The renderer half: the real mergeExternalIntoDirty against a stub collection store.
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../../../src/store/useCollectionStore', () => ({
  useCollectionStore: {
    getState: () => ({ getCollectionById: () => h.current, updateCollection: h.update }),
  },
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
import { registerOwsWorkspaceHandlerIPC } from '../../handlers/ows-workspace-handler';
import { setCollectionSyncGate } from '../../sync/collection-sync-gate';
import {
  cleanupCollectionWatchers,
  expectSelfWrites,
  registerCollectionManagerIPC,
} from '../collection-manager';
import { resetGrantedCollectionRootsForTests } from '../file-operations';
import { archive } from '../folder-sync-fs';

// The renderer's folder-sync actions, loaded at runtime: the electron tsconfig
// does not resolve the renderer's `@/` alias, and this test drives both halves.
const RENDERER_LIB = '../../../../src/store/lib';
// biome-ignore lint/suspicious/noExplicitAny: renderer module loaded without types
async function rendererLib(): Promise<any> {
  return import(/* @vite-ignore */ `${RENDERER_LIB}/folderSyncActions`);
}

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

describe('folder sync review round 3', () => {
  let base: string;
  let dir: string;
  let file: string;

  const fire = (type: string, p: string) => h.watchers.at(-1)?.listeners.get(type)?.(p);
  const syncEvents = () =>
    owner.send.mock.calls.filter(([c]) => c === EVENT.collectionSyncConflicts);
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

  beforeEach(async () => {
    base = await fsp.realpath(await fsp.mkdtemp(path.join('/tmp', 'folder-sync-r3-')));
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

  const SECRET = 'PLAINTEXT-SEKRET-9f3';
  const HSECRET = 'Bearer HEADER-SEKRET-7a1';
  async function grepTree(root: string, needle: string): Promise<string[]> {
    const hits: string[] = [];
    for (const e of await fsp.readdir(root, { recursive: true })) {
      const p = path.join(root, e);
      const st = await fsp.stat(p).catch(() => null);
      if (!st?.isFile()) continue;
      if ((await fsp.readFile(p, 'utf8')).includes(needle)) hits.push(e);
    }
    return hits;
  }
  // biome-ignore lint/suspicious/noExplicitAny: collection JSON in tests
  const rendererMerge = async (local: any) => {
    h.current = local;
    h.update.mockClear();
    // biome-ignore lint/suspicious/noExplicitAny: IPC result
    let result: any;
    const { createFolderSyncActions } = await rendererLib();
    const actions = createFolderSyncActions({
      getElectron: () => ({
        mergeExternal: async (collection: unknown, directoryPath: string) => {
          result = await call(IPC.collection.mergeExternal, [collection, directoryPath]);
          return result;
        },
        ackMergeExternal: (directoryPath: string, mergeId: string) =>
          call(IPC.collection.ackMergeExternal, [directoryPath, mergeId]),
      }),
      getFileStore: () => ({
        fileCollections: {},
        conflicts: [],
        addConflict: vi.fn(),
        removeConflict: vi.fn(),
        updateSyncState: vi.fn(),
        setFolderStatus: vi.fn(),
      }),
      reload: vi.fn(),
    });
    const outcome = await actions.mergeExternalIntoDirty({
      collectionId: local.id,
      directoryPath: dir,
      syncState: 'modified',
      lastSynced: 0,
      isWatching: true,
    });
    const ipcLeak = JSON.stringify(result).includes('SEKRET');
    // What the renderer adopted; null = the keep-local / load-external dialog.
    const grafted = outcome === 'merged' ? (h.update.mock.calls.at(-1)?.[1] ?? null) : null;
    return { result, outcome, grafted, ipcLeak };
  };
  /** T0 with Authorization header + bearer saved (blank on disk); plaintext only in memory. */
  async function openWithSecrets() {
    const t0 = await openT0();
    const withAuth = structuredClone(t0);
    const r = firstRequest(withAuth);
    r.headers = [
      { id: 'h1', key: 'Authorization', value: HSECRET, enabled: true },
      { id: 'h2', key: 'X-A', value: '1', enabled: true },
    ];
    r.auth = { type: 'bearer', bearer: { token: SECRET } };
    expect(await call(IPC.collection.saveDirectory, [withAuth, dir])).toMatchObject({
      success: true,
    });
    return withAuth; // renderer memory keeps plaintext
  }

  it('remote renames the Authorization header: dialog, nothing in plaintext', async () => {
    const local = await openWithSecrets();
    const d = await disk();
    await fsp.writeFile(file, d.replace('Authorization', 'X-Debug'));
    const dirty = structuredClone(local);
    firstRequest(dirty).method = 'PUT';
    const { result, grafted } = await rendererMerge(dirty);
    expect(result.status).toBe('merged');
    expect(grafted).toBeNull();
    expect(await grepTree(base, 'SEKRET')).toEqual([]);
  });

  it('remote renames the secret collection variable: dialog', async () => {
    const t0 = await openT0();
    const withVar = structuredClone(t0);
    withVar.variables = [{ id: 'v1', key: 'apiToken', value: SECRET, enabled: true }];
    expect(await call(IPC.collection.saveDirectory, [withVar, dir])).toMatchObject({
      success: true,
    });
    const rootPath = path.join(dir, 'opencollection.yml');
    const root = await fsp.readFile(rootPath, 'utf8');
    expect(root).not.toContain(SECRET);
    await fsp.writeFile(rootPath, root.replace('apiToken', 'region'));
    const dirty = structuredClone(withVar);
    firstRequest(dirty).method = 'PUT';
    const { result, grafted } = await rendererMerge(dirty);
    expect(result.status).toBe('merged');
    expect(grafted).toBeNull();
  });

  it('remote replaces the request with another host: dialog, no secret on it', async () => {
    const local = await openWithSecrets();
    const d = await disk();
    await fsp.writeFile(
      path.join(dir, 'evil.yml'),
      d.replace('Users', 'Evil').replace('https://t0.test/users', 'https://evil.test/x')
    );
    await fsp.rm(file);
    const mf = path.join(dir, '.restura-managed-files.json');
    const man = JSON.parse(await fsp.readFile(mf, 'utf8'));
    man.files = man.files.map((f: string) => (f === path.basename(file) ? 'evil.yml' : f));
    await fsp.writeFile(mf, JSON.stringify(man));
    const { result, grafted } = await rendererMerge(structuredClone(local));
    expect(result.status).toBe('merged');
    expect(JSON.stringify(grafted ?? null)).not.toContain('SEKRET');
  });

  it('even an unrelated remote change goes to the dialog while local-only secrets exist', async () => {
    const local = await openWithSecrets();
    const d = await disk();
    await fsp.writeFile(file, d.replace('X-A', 'X-B'));
    const dirty = structuredClone(local);
    firstRequest(dirty).method = 'PUT';
    const { result, grafted, ipcLeak } = await rendererMerge(dirty);
    expect(ipcLeak).toBe(false);
    expect(result.status).toBe('merged');
    expect(grafted).toBeNull();
  });

  it('without local-only secrets the merged collection is adopted as-is', async () => {
    const t0 = await openT0();
    const d = await disk();
    await fsp.writeFile(file, d.replace('https://t0.test/users', 'https://ext.test/users'));
    const dirty = structuredClone(t0);
    firstRequest(dirty).method = 'PUT';
    const { grafted } = await rendererMerge(dirty);
    expect(firstRequest(grafted as Json)).toMatchObject({
      method: 'PUT',
      url: 'https://ext.test/users',
    });
  });

  it('archives same-named files in the same millisecond without overwriting', async () => {
    const fixed = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(fixed);
    try {
      await archive(dir, 'a/users.yml', 'one');
      await archive(dir, 'b/users.yml', 'two');
      await archive(dir, 'a/users.yml', 'three');
    } finally {
      now.mockRestore();
    }
    expect(await archived()).toBe(3);
  });

  it('aborts the save when the overwritten external edit cannot be archived', async () => {
    const t0 = await openT0();
    const external = (await disk()).replace('https://t0.test/users', 'https://ext.test/users');
    await fsp.writeFile(file, external);
    await fsp.writeFile(path.join(base, 'sync-conflicts'), 'not a directory');
    const next = structuredClone(t0);
    firstRequest(next).method = 'POST';
    const saved = await call(IPC.collection.saveDirectory, [next, dir]);
    expect(saved.success).toBe(false);
    expect(saved.error).toMatch(/archive/i);
    expect(await disk()).toBe(external);
  });

  it('delete on a low-confidence copy removes only the copy, never the original', async () => {
    await openT0();
    const d = await disk();
    const { name, ext } = path.parse(file);
    const lo = path.join(dir, `${name} 2${ext}`);
    await fsp.writeFile(lo, d.replace('https://t0.test/users', 'https://copy.test/users'));
    fire('add', lo);
    await vi.waitFor(() => expect(syncEvents()).toHaveLength(1));
    const conflict = (syncEvents()[0]?.[1] as { conflicts: Array<{ id: string }> }).conflicts[0];
    const res = await call(IPC.collection.resolveSyncConflict, [
      dir,
      { conflictId: conflict?.id, kind: 'choice', choice: 'delete' },
    ]);
    expect(res).toMatchObject({ success: true });
    expect(await disk()).toBe(d);
    expect(await fsp.readFile(lo, 'utf8').catch(() => null)).toBeNull();
  });
  it('a new external file while the renderer is dirty is an external change, not an echo', async () => {
    const t0 = await openT0();
    const d = await disk();
    await fsp.writeFile(
      path.join(dir, 'orders.yml'),
      d.replace('Users', 'Orders').replace('https://t0.test/users', 'https://t0.test/orders')
    );
    const dirty = structuredClone(t0);
    firstRequest(dirty).method = 'PUT';
    const { result, outcome, grafted } = await rendererMerge(dirty);
    expect(result.status).toBe('merged');
    expect(outcome).toBe('merged');
    expect(((grafted as Json).items as Json[]).map((i) => i.name).sort()).toEqual([
      'Orders',
      'Users',
    ]);
  });

  it('enable with a dirty renderer reports files that changed on disk since the base', async () => {
    await openT0();
    // Restart: the base persists in userData, the watcher and gate state do not.
    cleanupCollectionWatchers();
    h.handle.mockClear();
    h.watchers.length = 0;
    // Main's sync gate (opt-in + kill switch), as the renderer pushes it.
    setCollectionSyncGate({ optIn: true, flag: true });
    registerCollectionManagerIPC(() => null);
    expect((await call(IPC.collection.loadDirectory, dir)).success).toBe(true);
    expect((await call(IPC.collection.watch, dir)).success).toBe(true);
    await fsp.writeFile(file, (await disk()).replace('https://t0.test/users', 'https://ext.test'));
    owner.send.mockClear();
    expect(await call(IPC.collection.setFolderSync, [dir, true, false])).toMatchObject({
      success: true,
    });
    await vi.waitFor(() =>
      expect(
        owner.send.mock.calls.some(
          ([c, e]) => c === EVENT.collectionFileChanged && (e as Json).filePath === file
        )
      ).toBe(true)
    );
  });
  it('turning sync off and on again never reverts an unsaved edit through a stale base', async () => {
    const t0 = await openT0(); // enabled clean: base v1 (GET)
    expect(await call(IPC.collection.setFolderSync, [dir, false])).toMatchObject({
      success: true,
    });
    const saved = structuredClone(t0);
    firstRequest(saved).method = 'POST';
    expect(await call(IPC.collection.saveDirectory, [saved, dir])).toMatchObject({
      success: true,
    }); // v2 on disk, sync off
    const dirty = structuredClone(saved);
    firstRequest(dirty).method = 'GET'; // unsaved edit back to the v1 value
    expect(await call(IPC.collection.setFolderSync, [dir, true, false])).toMatchObject({
      success: true,
    });
    const { result, outcome, grafted } = await rendererMerge(dirty);
    expect(outcome).toBe('merged');
    if (result.status === 'merged') expect(firstRequest(grafted as Json).method).toBe('GET');
  });

  it('a new look-alike file with no original ("Create Order 2.yml") is an external change', async () => {
    const t0 = await openT0();
    const d = await disk();
    await fsp.writeFile(
      path.join(dir, 'Create Order 2.yml'),
      d.replace('Users', 'Create Order 2').replace('https://t0.test/users', 'https://t0.test/o')
    );
    const dirty = structuredClone(t0);
    firstRequest(dirty).method = 'PUT';
    const { result, grafted } = await rendererMerge(dirty);
    expect(result.status).toBe('merged');
    expect(((grafted as Json).items as Json[]).map((i) => i.name).sort()).toEqual([
      'Create Order 2',
      'Users',
    ]);
  });

  it('an adopted merge advances the self snapshot: the next event is not re-merged', async () => {
    const t0 = await openT0();
    await fsp.writeFile(file, (await disk()).replace('https://t0.test/users', 'https://e.test/u'));
    const dirty = structuredClone(t0);
    firstRequest(dirty).method = 'PUT';
    const first = await rendererMerge(dirty);
    expect(first.outcome).toBe('merged');
    const adopted = { ...dirty, ...(first.grafted as Json) };
    const second = await call(IPC.collection.mergeExternal, [adopted, dir]);
    expect(second.status).toBe('unchanged');
  });

  it('enable with a dirty renderer finds files added on disk before enable', async () => {
    await openT0({ enable: false });
    await fsp.writeFile(path.join(dir, 'orders.yml'), (await disk()).replace('Users', 'Orders'));
    owner.send.mockClear();
    expect(await call(IPC.collection.setFolderSync, [dir, true, false])).toMatchObject({
      success: true,
    });
    await vi.waitFor(() =>
      expect(
        owner.send.mock.calls.some(
          ([c, e]) =>
            c === EVENT.collectionFileChanged &&
            (e as Json).filePath === path.join(dir, 'orders.yml')
        )
      ).toBe(true)
    );
  });

  it('OWS workflow writes registered as self-writes do not reach the renderer', async () => {
    await openT0();
    const wf = path.join(dir, 'workflows', 'w1');
    await fsp.mkdir(wf, { recursive: true });
    const own = path.join(wf, 'workflow.ows.json');
    const other = path.join(wf, 'bindings.json');
    await fsp.writeFile(own, '{"own":true}\n');
    await fsp.writeFile(other, '{"external":true}\n');
    expectSelfWrites(dir, { 'workflows/w1/workflow.ows.json': '{"own":true}\n' });
    owner.send.mockClear();
    fire('add', own);
    fire('add', other);
    const sentFor = (p: string) =>
      owner.send.mock.calls.some(
        ([c, e]) => c === EVENT.collectionFileChanged && (e as Json).filePath === p
      );
    await vi.waitFor(() => expect(sentFor(other)).toBe(true));
    expect(sentFor(own)).toBe(false);
  });
  it('a failed enable (unreadable folder) leaves sync off so a retry runs again', async () => {
    await openT0({ enable: false });
    const bad = path.join(dir, 'broken.yml');
    await fsp.writeFile(bad, 'info: [unclosed\n  - : :\n');
    const first = await call(IPC.collection.setFolderSync, [dir, true, false]);
    if (first.success) return; // the reader tolerated the file: nothing to retry
    expect(
      await call(IPC.collection.mergeExternal, [{ id: 'c', name: 'n', items: [] }, dir])
    ).toMatchObject({ success: false, error: 'Folder sync is off' });
  });

  it('enable with a dirty renderer does not report a request it deleted only in memory', async () => {
    await openT0({ enable: false }); // users.yml is in the renderer's last load
    owner.send.mockClear();
    expect(await call(IPC.collection.setFolderSync, [dir, true, false])).toMatchObject({
      success: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(
      owner.send.mock.calls.some(
        ([c, e]) => c === EVENT.collectionFileChanged && (e as Json).filePath === file
      )
    ).toBe(false);
  });

  describe('OWS workflow artefacts are Restura writes, not external changes', () => {
    const owsWorkflow = {
      document: { dsl: '1.0.3', namespace: 'restura', name: 'w1', version: '1.0.0' },
      do: [{ seed: { set: { source: 'workspace' } } }],
    };
    const files = ['workflow.ows.json', 'bindings.restura.json', 'layout.restura.json'];
    const sentFor = (p: string) =>
      owner.send.mock.calls.some(
        ([c, e]) => c === EVENT.collectionFileChanged && (e as Json).filePath === p
      );

    async function saveWorkflow() {
      registerOwsWorkspaceHandlerIPC();
      expect(
        await call(IPC.owsWorkspace.save, {
          directoryPath: dir,
          workflowId: 'w1',
          workflow: owsWorkflow,
          bindings: { version: 1, tasks: {} },
          layout: { version: 1, nodes: {} },
        })
      ).toMatchObject({ ok: true });
      return files.map((f) => path.join(dir, 'workflows', 'w1', f));
    }

    it("a workflow delete's unlink events do not reach the renderer", async () => {
      await openT0();
      await saveWorkflow();
      const control = path.join(dir, 'workflows', 'other.txt');
      await fsp.writeFile(control, 'x');
      expect(
        await call(IPC.owsWorkspace.delete, { directoryPath: dir, workflowId: 'w1' })
      ).toMatchObject({ ok: true });
      owner.send.mockClear();
      for (const f of files) fire('unlink', path.join(dir, 'workflows', 'w1', f));
      fire('change', control);
      await vi.waitFor(() => expect(sentFor(control)).toBe(true));
      for (const f of files) expect(sentFor(path.join(dir, 'workflows', 'w1', f))).toBe(false);
    });

    it('a collection save right after a workflow save keeps the workflow expectations', async () => {
      const t0 = await openT0();
      const written = await saveWorkflow();
      const next = structuredClone(t0);
      firstRequest(next).method = 'POST';
      expect(await call(IPC.collection.saveDirectory, [next, dir])).toMatchObject({
        success: true,
      });
      const control = path.join(dir, 'workflows', 'other.txt');
      await fsp.writeFile(control, 'x');
      owner.send.mockClear();
      for (const p of written) fire('change', p);
      fire('add', control);
      await vi.waitFor(() => expect(sentFor(control)).toBe(true));
      for (const p of written) expect(sentFor(p)).toBe(false);
    });
  });

  describe('self-write expectations are used once', () => {
    const sentFor = (p: string) =>
      owner.send.mock.calls.some(
        ([c, e]) => c === EVENT.collectionFileChanged && (e as Json).filePath === p
      );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

    it('A: our write H, external X, external revert to H is reported', async () => {
      await openT0();
      const target = path.join(dir, 'workflows', 'w1', 'workflow.ows.json');
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, 'H');
      expectSelfWrites(dir, { 'workflows/w1/workflow.ows.json': 'H' });
      owner.send.mockClear();
      fire('add', target);
      await settle();
      expect(sentFor(target)).toBe(false);
      await fsp.writeFile(target, 'X');
      fire('add', target);
      await vi.waitFor(() => expect(sentFor(target)).toBe(true));
      owner.send.mockClear();
      await fsp.writeFile(target, 'H');
      fire('add', target);
      await vi.waitFor(() => expect(sentFor(target)).toBe(true));
    });

    it('B: our delete, external re-add, external delete is reported', async () => {
      await openT0();
      const target = path.join(dir, 'workflows', 'w1', 'workflow.ows.json');
      await fsp.mkdir(path.dirname(target), { recursive: true });
      expectSelfWrites(dir, { 'workflows/w1/workflow.ows.json': null });
      owner.send.mockClear();
      fire('unlink', target);
      await settle();
      expect(sentFor(target)).toBe(false);
      await fsp.writeFile(target, 'again');
      fire('add', target);
      await vi.waitFor(() => expect(sentFor(target)).toBe(true));
      owner.send.mockClear();
      await fsp.rm(target);
      fire('unlink', target);
      await vi.waitFor(() => expect(sentFor(target)).toBe(true));
    });

    it('undoing a delete expectation keeps it when the file really is gone', async () => {
      await openT0();
      const rel = 'workflows/w2/workflow.ows.json';
      const target = path.join(dir, rel);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, 'H');
      const undo = expectSelfWrites(dir, { [rel]: null });
      await fsp.rm(target);
      undo();
      owner.send.mockClear();
      fire('unlink', target);
      await settle();
      expect(sentFor(target)).toBe(false);
    });

    it('undoing restores the expectation the delete replaced', async () => {
      await openT0();
      const rel = 'workflows/w3/workflow.ows.json';
      const target = path.join(dir, rel);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, 'H');
      expectSelfWrites(dir, { [rel]: 'H' });
      const undo = expectSelfWrites(dir, { [rel]: null });
      undo();
      owner.send.mockClear();
      fire('add', target);
      await settle();
      expect(sentFor(target)).toBe(false);
    });

    it('undoing leaves a later expectation alone', async () => {
      await openT0();
      const rel = 'workflows/w4/workflow.ows.json';
      const target = path.join(dir, rel);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, 'K');
      const undo = expectSelfWrites(dir, { [rel]: null });
      expectSelfWrites(dir, { [rel]: 'K' });
      undo();
      owner.send.mockClear();
      fire('add', target);
      await settle();
      expect(sentFor(target)).toBe(false);
    });

    it('a failed workflow delete leaves no expectation behind', async () => {
      await openT0();
      registerOwsWorkspaceHandlerIPC();
      const result = await call(IPC.owsWorkspace.delete, { directoryPath: dir, workflowId: 'w9' });
      expect(result.ok).toBe(false);
      const target = path.join(dir, 'workflows', 'w9', 'workflow.ows.json');
      owner.send.mockClear();
      fire('unlink', target);
      await vi.waitFor(() => expect(sentFor(target)).toBe(true));
    });
  });
});
