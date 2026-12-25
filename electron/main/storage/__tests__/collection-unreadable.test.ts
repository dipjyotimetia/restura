// @vitest-environment node
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { postmanBlockedReasonFor } from '@shared/collections/postman/auth-guard';
import { addItem, moveItem, updateItem } from '@shared/collections/tree-edit';
import type { UnreadableFile } from '@shared/opencollection/unreadable-files';
import type { Collection, CollectionItem } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  home: '/tmp/restura-no-such-dir',
  handle: vi.fn(),
  openPath: vi.fn(async () => ''),
  showItemInFolder: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => h.home) },
  dialog: {},
  ipcMain: { handle: h.handle },
  shell: { openPath: h.openPath, showItemInFolder: h.showItemInFolder },
}));
vi.mock('chokidar', () => {
  const watcher = { on: () => watcher, close: vi.fn(async () => undefined) };
  return { default: { watch: () => watcher } };
});

import { loadCollectionDirectory } from '@shared/opencollection/node/fs-reader';
import { IPC } from '../../../shared/channels';
import { cleanupCollectionWatchers, registerCollectionManagerIPC } from '../collection-manager';
import { loadEveryFile, planCollectionSave } from '../collection-unreadable';

interface Result {
  success: boolean;
  error?: string;
  collection?: Collection;
  itemFiles?: Record<string, string>;
  unreadableFiles?: UnreadableFile[];
  heldItems?: string[];
}

const event = {
  sender: { id: 1, isDestroyed: () => false, on: vi.fn(), once: vi.fn(), send: vi.fn() },
  senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
};
function call(channel: string, ...args: unknown[]): Promise<Result> {
  const entry = h.handle.mock.calls.find(([name]) => name === channel);
  return (entry?.[1] as (e: unknown, ...a: unknown[]) => Promise<Result>)(event, ...args);
}

const request = (name: string, seq = 1, url = `https://${name.toLowerCase()}.test`) =>
  `info:\n  name: ${name}\n  type: http\n  seq: ${seq}\nhttp:\n  method: GET\n  url: ${url}\n`;
const CONFLICT = `info:\n  name: Users\n  type: http\nhttp:\n<<<<<<< HEAD\n  url: a\n=======\n  url: b\n>>>>>>> x\n`;
const ROOT = 'opencollection: "1.0.0"\ninfo:\n  name: Demo\n';

describe('a folder collection with files that cannot be read', () => {
  let dir: string;
  const write = async (file: string, text: string) => {
    await fsp.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fsp.writeFile(path.join(dir, file), text);
  };
  const read = (file: string) => fsp.readFile(path.join(dir, file), 'utf8');
  const list = async () =>
    (await fsp.readdir(dir, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
      .filter((file) => !file.startsWith('.'))
      .sort();
  const manifest = async (): Promise<string[]> =>
    JSON.parse(await read('.restura-managed-files.json')).files;
  const load = () => call(IPC.collection.loadDirectory, dir);
  const save = (collection: Collection, view?: { itemFiles: object; unreadable: string[] }) =>
    call(IPC.collection.saveDirectory, collection, dir, view);
  const find = (items: CollectionItem[], name: string): CollectionItem => {
    const all = (level: CollectionItem[]): CollectionItem[] =>
      level.flatMap((item) => [item, ...all(item.items ?? [])]);
    return all(items).find((item) => item.name === name)!;
  };

  beforeEach(async () => {
    h.home = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'unreadable-')));
    dir = path.join(h.home, 'col');
    h.handle.mockClear();
    h.showItemInFolder.mockClear();
    registerCollectionManagerIPC(() => null);
    await write('opencollection.yml', ROOT);
    await write('orders.yml', request('Orders', 2));
    await write('users/_folder.yaml', 'info:\n  name: People\n  seq: 3\n');
    await write('users/get.yml', request('Users'));
  });
  afterEach(async () => {
    cleanupCollectionWatchers();
    await fsp.rm(h.home, { recursive: true, force: true });
  });

  it('opens with the rest, says why a file is missing, and saves around it', async () => {
    await write('users/get.yml', CONFLICT);
    await write('notes.yaml', 'steps: []\n');
    const loaded = await load();
    expect(loaded.collection?.items.map((item) => item.name)).toEqual(['Orders', 'People']);
    expect(loaded.unreadableFiles).toEqual([
      { path: 'users/get.yml', line: 5, kind: 'yaml', reason: expect.stringMatching(/conflict/) },
    ]);
    // The broken file's folder is renamed in the app.
    const people = find(loaded.collection!.items, 'People').id;
    const renameFolder = (from: Collection, name: string) => updateItem(from, people, { name });
    const collection = renameFolder(loaded.collection!, 'Staff');
    const saved = await save(collection, {
      itemFiles: loaded.itemFiles!,
      unreadable: ['users/get.yml'],
    });
    expect(saved).toMatchObject({ success: true, heldItems: [] });
    expect(saved.unreadableFiles).toEqual(loaded.unreadableFiles);
    expect(await list()).toContain('users/get.yml');
    expect(await read('users/get.yml')).toBe(CONFLICT);
    // The folder's settings stay with the file that needs them.
    expect(await list()).toContain('users/_folder.yaml');
    expect(await read('notes.yaml')).toBe('steps: []\n');

    // Renaming it back: the settings left behind are the folder's again.
    const again = await save(renameFolder(collection, 'Users'), {
      itemFiles: saved.itemFiles!,
      unreadable: [],
    });
    expect(again).toMatchObject({ success: true });
    expect(await read('users/_folder.yaml')).toContain('Users');
    expect(await read('users/get.yml')).toBe(CONFLICT);
  });

  it('never gives another request the name of a broken file, or its folder', async () => {
    await write('orders.yaml', 'a: [');
    await fsp.rm(path.join(dir, 'orders.yml'));
    await write('users/_folder.yaml', 'a: [');
    const loaded = await load();
    const collection = loaded.collection!;
    const { request: http } = find(collection.items, 'Users');
    const folder: CollectionItem = {
      id: 'new-folder',
      name: 'Users',
      type: 'folder',
      items: [{ id: 'inner', name: 'Inner', type: 'request', request: http! }],
    };
    const fresh = { id: 'new', name: 'Orders', type: 'request' as const, request: http! };
    collection.items = [folder, fresh, ...collection.items];
    const saved = await save(collection, { itemFiles: loaded.itemFiles!, unreadable: [] });
    expect(saved).toMatchObject({ success: true });
    expect(saved.itemFiles).toMatchObject({
      new: 'orders-2.yaml',
      'new-folder': 'users-2/_folder.yaml',
    });
    expect(await read('orders.yaml')).toBe('a: [');
    expect(await read('users/_folder.yaml')).toBe('a: [');
  });

  it('does not delete a request that a pull added and the window never showed', async () => {
    const loaded = await load();
    const first = await save(loaded.collection!, { itemFiles: loaded.itemFiles!, unreadable: [] });
    // Another machine saved the same folder with one request more, in a new sub-folder.
    await write('team/_folder.yaml', 'info:\n  name: Team\n');
    await write('team/new.yaml', request('New'));
    const files = [...(await manifest()), 'team/_folder.yaml', 'team/new.yaml'];
    await write('.restura-managed-files.json', JSON.stringify({ version: 1, files }));
    cleanupCollectionWatchers();
    h.handle.mockClear();
    registerCollectionManagerIPC(() => null);

    const orders = find(loaded.collection!.items, 'Orders').id;
    const saved = await save(
      { ...loaded.collection!, items: loaded.collection!.items.filter(({ id }) => id !== orders) },
      { itemFiles: first.itemFiles!, unreadable: [] }
    );
    expect(saved).toMatchObject({ success: true, heldItems: [] });
    expect(saved.unreadableFiles).toEqual([
      expect.objectContaining({ path: 'team/new.yaml', kind: 'not-loaded' }),
    ]);
    // What was deleted in the app is gone; what it never showed is not.
    expect(await list()).not.toContain('orders.yml');
    expect(await list()).toEqual(expect.arrayContaining(['team/_folder.yaml', 'team/new.yaml']));
    expect(await manifest()).toEqual(
      expect.arrayContaining(['team/_folder.yaml', 'team/new.yaml'])
    );
    expect(find((await load()).collection!.items, 'New')).toBeDefined();
  });

  it('holds back the open request whose file turned unreadable, and saves the others', async () => {
    const loaded = await load();
    const users = find(loaded.collection!.items, 'Users');
    const orders = find(loaded.collection!.items, 'Orders');
    const collection = updateItem(
      updateItem(loaded.collection!, users.id, { name: 'Renamed in the app' }),
      orders.id,
      { name: 'Orders 2' }
    );
    await write('users/get.yml', CONFLICT);
    const saved = await save(collection, { itemFiles: loaded.itemFiles!, unreadable: [] });
    expect(saved).toMatchObject({ success: true, heldItems: [users.id] });
    expect(saved.itemFiles?.[users.id]).toBe('users/get.yml');
    expect(await read('users/get.yml')).toBe(CONFLICT);
    expect(await list()).toEqual([
      'opencollection.yml',
      'orders-2.yml',
      'users/_folder.yaml',
      'users/get.yml',
    ]);
  });

  it('still owns a held file once it is fixed, so the version in the app can replace it', async () => {
    const loaded = await load();
    const view = { itemFiles: loaded.itemFiles!, unreadable: [] };
    expect(await save(loaded.collection!, view)).toMatchObject({ success: true });
    const { collection, itemFiles } = await load();
    const users = find(collection!.items, 'Users');
    const edited = updateItem(collection!, users.id, { name: 'Users 2' });
    await write('users/get.yml', CONFLICT);
    // Seen by a load and by two saves: none of them forgets it.
    await load();
    for (let i = 0; i < 2; i += 1) {
      const held = await save(edited, { itemFiles: itemFiles!, unreadable: ['users/get.yml'] });
      expect(held).toMatchObject({ success: true, heldItems: [users.id] });
      expect(await manifest()).toContain('users/get.yml');
    }
    expect(await read('users/get.yml')).toBe(CONFLICT);

    await write('users/get.yml', request('Fixed'));
    const spared = await save(edited, { itemFiles: itemFiles!, unreadable: ['users/get.yml'] });
    expect(spared).toMatchObject({ unreadableFiles: [{ kind: 'not-loaded' }] });
    expect(await read('users/get.yml')).toBe(request('Fixed'));
    // Keep local: the window releases the file.
    const kept = await save(edited, { itemFiles: spared.itemFiles!, unreadable: [] });
    expect(kept).toMatchObject({ success: true, heldItems: [], unreadableFiles: [] });
    expect(await list()).toEqual([
      'opencollection.yml',
      'orders.yml',
      'users/_folder.yaml',
      'users/users-2.yml',
    ]);
    expect(await manifest()).toEqual(await list());
  });

  it('goes on listing a file that is YAML but not a request any more', async () => {
    const first = await load();
    const steps = 'steps: []\n';
    await write('orders.yml', steps);
    const listed = [{ path: 'orders.yml', kind: 'schema' }];
    // By this session's loads alone, before the folder has a manifest.
    expect((await load()).unreadableFiles).toMatchObject(listed);
    expect((await load()).unreadableFiles).toMatchObject(listed);
    const view = { itemFiles: first.itemFiles!, unreadable: ['orders.yml'] };
    expect(await save(first.collection!, view)).toMatchObject({ unreadableFiles: listed });
    // And by the manifest after a restart.
    cleanupCollectionWatchers();
    expect((await load()).unreadableFiles).toMatchObject(listed);
    expect(await save(first.collection!, view)).toMatchObject({ unreadableFiles: listed });
    expect(await read('orders.yml')).toBe(steps);
  });

  it('removes folder settings that were left for a held file once it is fixed', async () => {
    const loaded = await load();
    const people = find(loaded.collection!.items, 'People').id;
    const renamed = updateItem(loaded.collection!, people, { name: 'Staff' });
    await write('users/get.yml', CONFLICT);
    const saved = await save(renamed, { itemFiles: loaded.itemFiles!, unreadable: [] });
    expect(await list()).toContain('users/_folder.yaml');
    await write('users/get.yml', request('Users'));
    await save(renamed, { itemFiles: saved.itemFiles!, unreadable: [] });
    expect(await list()).toEqual([
      'opencollection.yml',
      'orders.yml',
      'staff/_folder.yaml',
      'staff/get.yml',
    ]);
  });

  it('does not delete a file that was fixed after the window loaded without it', async () => {
    await write('users/get.yml', CONFLICT);
    const loaded = await load();
    // As if an earlier save, before it broke, had listed it.
    await write(
      '.restura-managed-files.json',
      JSON.stringify({ version: 1, files: ['opencollection.yml', 'orders.yml', 'users/get.yml'] })
    );
    cleanupCollectionWatchers();
    await write('users/get.yml', request('Users'));
    const view = { itemFiles: loaded.itemFiles!, unreadable: ['users/get.yml', 'gone.yml'] };
    const saved = await save(loaded.collection!, view);
    expect(saved.unreadableFiles).toEqual([
      { path: 'users/get.yml', kind: 'not-loaded', reason: expect.any(String) },
    ]);
    expect(await read('users/get.yml')).toBe(request('Users'));
  });

  it('saves over a folder written by hand after a restart with unsaved edits', async () => {
    const loaded = await load();
    const orders = find(loaded.collection!.items, 'Orders');
    await write('added.yaml', request('Added'));
    // A restart forgets the load; unsaved edits keep the window from loading again.
    cleanupCollectionWatchers();
    const collection = updateItem(loaded.collection!, orders.id, { name: 'Orders 2' });
    const saved = await save(collection, { itemFiles: loaded.itemFiles!, unreadable: [] });
    expect(saved).toMatchObject({ success: true });
    expect(await list()).toEqual([
      'added.yaml',
      'opencollection.yml',
      'orders-2.yml',
      'users/_folder.yaml',
      'users/get.yml',
    ]);
  });

  it('treats a folder with unreadable settings as one: nothing in it is written', async () => {
    const loaded = await load();
    const people = find(loaded.collection!.items, 'People');
    const orders = find(loaded.collection!.items, 'Orders');
    // Edited inside, and a request moved in: its own file is the only copy on disk.
    let collection = updateItem(loaded.collection!, find(loaded.collection!.items, 'Users').id, {
      name: 'Edited',
    });
    collection = moveItem(collection, orders.id, { parentId: people.id });
    collection = addItem(collection, { ...orders, id: 'new', name: 'New' }, people.id);
    await write('users/_folder.yaml', 'info: 5\n');
    const before = await list();
    const saved = await save(collection, { itemFiles: loaded.itemFiles!, unreadable: [] });
    expect(saved).toMatchObject({
      success: true,
      heldItems: [people.id],
      unreadableFiles: [{ path: 'users/_folder.yaml', kind: 'schema' }],
    });
    expect(await list()).toEqual(before);
    expect(await read('users/get.yml')).toBe(request('Users'));
  });

  it('keeps what the root document holds for a request it could not read', async () => {
    const extensions = [
      'extensions:',
      '  x-other: 1',
      '  x-restura-contract: text',
      '  x-restura-http:',
      '    requests:',
      '      - { path: [People, Users], httpVersion: http2 }',
      '      - { path: [Orders], httpVersion: http2 }',
      '  x-restura-grpc:',
      '    schemas: { abc: { kind: proto, fileName: a.proto, text: x }, def: { kind: proto } }',
      '    requests:',
      '      - { path: [People, Call], schema: abc }',
      '  x-restura-auth:',
      '    entries:',
      '      - { target: request, path: [People, Users], type: ntlm, workstation: W }',
      '      - { target: collection, path: [], type: ntlm, workstation: W }',
      '  x-restura-sse:',
      '    - { info: { name: Ticks, type: sse }, folderPath: [People], sse: { url: "https://s.test" } }',
      '    - { info: { name: Root, type: sse }, sse: { url: "https://s.test" } }',
      '',
    ].join('\n');
    await write('opencollection.yml', ROOT + extensions);
    await write('users/_folder.yaml', 'a: [');
    await write('users/get.yml', 'a: [');
    const loaded = await load();
    const { items } = loaded.collection!;
    // Not moved to the root because its folder has no name right now.
    expect(items.map((item) => item.name)).toEqual(['Orders', 'Root']);
    const collection = updateItem(loaded.collection!, find(items, 'Orders').id, {
      name: 'Orders 2',
    });
    const view = { itemFiles: loaded.itemFiles!, unreadable: [] };
    expect(await save(collection, view)).toMatchObject({ success: true });
    const root = (await loadCollectionDirectory(dir, { keepGoing: true })).collection;
    expect(root.extensions).toMatchObject({
      'x-restura-http': {
        requests: [
          { path: ['Orders 2'], httpVersion: 'http2' },
          { path: ['People', 'Users'], httpVersion: 'http2' },
        ],
      },
      'x-restura-grpc': {
        schemas: { abc: { kind: 'proto', fileName: 'a.proto', text: 'x' } },
        requests: [{ path: ['People', 'Call'], schema: 'abc' }],
      },
      'x-restura-auth': { entries: [{ path: ['People', 'Users'] }] },
      'x-restura-sse': [
        { info: { name: 'Root' } },
        { info: { name: 'Ticks' }, folderPath: ['People'] },
      ],
    });
    // Saving again adds nothing twice.
    expect(await save(collection, view)).toMatchObject({ success: true });
    const once = (await loadCollectionDirectory(dir, { keepGoing: true })).collection;
    expect(once.extensions).toEqual(root.extensions);
  });

  it('refuses to open or save over an unreadable root document', async () => {
    const loaded = await load();
    const broken = `${ROOT}<<<<<<< HEAD\n`;
    await write('opencollection.yml', broken);
    expect(await load()).toMatchObject({
      success: false,
      error: expect.stringMatching(/^Could not read opencollection\.yml: Invalid YAML \(line 4\)/),
      unreadableFiles: [{ path: 'opencollection.yml', line: 4 }],
    });
    const saved = await save(loaded.collection!, { itemFiles: loaded.itemFiles!, unreadable: [] });
    expect(saved).toMatchObject({
      success: false,
      error: expect.stringContaining('Nothing was saved'),
      unreadableFiles: [{ path: 'opencollection.yml' }],
    });
    expect(await read('opencollection.yml')).toBe(broken);

    // Fixed: a save replaces the root as always, even if the window noted it as unreadable.
    await write('opencollection.yml', ROOT);
    expect(
      await save(loaded.collection!, {
        itemFiles: loaded.itemFiles!,
        unreadable: ['opencollection.yml'],
      })
    ).toMatchObject({ success: true, unreadableFiles: [] });
  });

  it('lends no credential to requests under settings it could not read, or replaces them', async () => {
    await write('opencollection.yml', `${ROOT}request:\n  auth: { type: bearer, token: ROOT }\n`);
    const settings =
      'info:\n  name: People\n  seq: 3\nrequest:\n  auth: { type: basic, username: ann }\n';
    await write('users/_folder.yaml', `<<<<<<< HEAD\n${settings}`);
    const loaded = await load();
    const collection = loaded.collection!;
    const users = find(collection.items, 'Users');
    const requestId = users.request!.id;
    expect(postmanBlockedReasonFor(collection, requestId, 'Restura')).toBe(
      'not sent: users/_folder.yaml cannot be read, so the auth of the folder "users" is not known; ' +
        'Restura will not send another credential in its place. Fix the file, or choose an auth or ' +
        '"No Auth" for the request.'
    );
    // The choice is the user's, and requests outside the folder go out as before.
    const own = { type: 'none' as const, inherit: false };
    expect(postmanBlockedReasonFor(collection, requestId, 'Restura', own)).toBeUndefined();
    const orders = find(collection.items, 'Orders').request!.id;
    expect(postmanBlockedReasonFor(collection, orders, 'Restura')).toBeUndefined();

    // Fixed since. "Keep local" is about the request that was edited, not about the settings.
    await write('users/_folder.yaml', settings);
    const edited = updateItem(collection, users.id, {
      request: { ...users.request!, url: 'https://edited.test' } as typeof users.request,
    });
    const saved = await save(edited, { itemFiles: loaded.itemFiles!, unreadable: [] });
    expect(saved).toMatchObject({ success: true, heldItems: [] });
    expect(await read('users/_folder.yaml')).toBe(settings);
    expect(await read('users/get.yml')).toContain('https://edited.test');
  });

  it('protects files in a sub-folder that was closed and can be listed again', async () => {
    const loaded = await load();
    const plan = await planCollectionSave(
      { ...loaded.collection!, items: [] },
      dir,
      ['opencollection.yml', 'orders.yml', 'users/_folder.yaml', 'users/get.yml'],
      { itemFiles: {}, unreadable: ['users'] },
      { hasRoot: true, load: {} }
    );
    expect(plan.managedFiles).toEqual(['opencollection.yml', 'orders.yml']);
    expect(plan.keptFiles).toEqual(['users/_folder.yaml', 'users/get.yml']);
    expect(plan.unreadableFiles).toMatchObject([{ path: 'users', kind: 'not-loaded' }]);
  });

  it('needs to know which file an item is in only when something is held', async () => {
    const loaded = await load();
    const collection = loaded.collection!;
    // A folder whose cached copy no longer matches its items.
    find(collection.items, 'People').items = [];
    const view = { itemFiles: {}, unreadable: [] };
    const options = { hasRoot: true, load: {} };
    await expect(planCollectionSave(collection, dir, [], view, options)).resolves.toMatchObject({
      itemFiles: {},
    });
    await write('orders.yml', 'a: [');
    await expect(planCollectionSave(collection, dir, [], view, options)).rejects.toThrow(
      'which file each item is in'
    );
  });

  it('merges a synced folder only when every file can be read', async () => {
    await expect(loadEveryFile(dir, {})).resolves.toMatchObject({ unreadableFiles: [] });
    await write('orders.yml', 'info: { name: Orders, type: http }\n');
    await expect(loadEveryFile(dir, {})).rejects.toThrow('orders.yml is not a valid request file');
  });

  it('shows a file of an open collection in its folder, and nothing else', async () => {
    const show = (target: string) => call(IPC.collection.openInExplorer, target);
    expect(await show(path.join(dir, 'orders.yml'))).toMatchObject({ error: 'Access denied' });
    await call(IPC.collection.watch, dir);
    expect(await show(path.join(dir, 'orders.yml'))).toEqual({ success: true });
    expect(h.showItemInFolder).toHaveBeenCalledWith(path.join(dir, 'orders.yml'));
    expect(await show(path.join(dir, 'gone.yml'))).toMatchObject({
      success: false,
      error: 'The file is no longer there',
    });
    expect(await show(path.join(dir, '..', 'other.yml'))).toMatchObject({ error: 'Access denied' });
    expect(await show(dir)).toEqual({ success: true });
    expect(h.openPath).toHaveBeenCalledWith(dir);
    await fsp.rm(dir, { recursive: true });
    expect(await show(dir)).toMatchObject({ success: false });
  });
});
