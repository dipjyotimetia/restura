// @vitest-environment node
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { addItem, moveItem, removeItem, updateItem } from '@shared/collections/tree-edit';
import type { Collection, CollectionItem } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ home: '/tmp/restura-no-such-dir', handle: vi.fn() }));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => h.home) },
  dialog: {},
  ipcMain: { handle: h.handle },
  shell: {},
}));

import { IPC } from '../../../shared/channels';
import { cleanupCollectionWatchers, registerCollectionManagerIPC } from '../collection-manager';

interface Result {
  success: boolean;
  error?: string;
  collection?: Collection;
  itemFiles?: Record<string, string>;
  rewrittenFiles?: string[];
  redactions?: Record<string, string[]>;
}
interface Opened {
  collection: Collection;
  itemFiles: Record<string, string>;
}

const ROOT = '# Our shop\nopencollection: "1.0.0"\ninfo:\n  name: Shop\n';
const LOGIN = [
  '# How to sign in',
  'info:',
  '  name: Login',
  '  type: http',
  '  tags: [auth, smoke]',
  'http:',
  '  url: https://shop.test/login # the real one',
  '  method: POST',
  '  auth: { type: bearer, token: "{{token}}" }',
  'docs: Ask Ann for an account.',
  'settings:',
  '  timeout: 5000',
  '',
].join('\n');
const FLOW = '{info: {name: Flow style, type: http}, http: {method: GET, url: "https://f.test"}}\n';

describe('what a save leaves of files that people wrote', () => {
  let dir: string;
  const write = async (file: string, text: string | Uint8Array) => {
    await fsp.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fsp.writeFile(path.join(dir, file), text);
  };
  const read = (file: string) => fsp.readFile(path.join(dir, file), 'utf8');
  const snapshot = async (): Promise<Record<string, string>> => {
    const entries = await fsp.readdir(dir, { recursive: true, withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
      .sort();
    return Object.fromEntries(await Promise.all(files.map(async (f) => [f, await read(f)])));
  };
  const call = (channel: string, ...args: unknown[]): Promise<Result> => {
    const entry = h.handle.mock.calls.find(([name]) => name === channel);
    const event = { senderFrame: { url: 'file:///app/dist/web/index.html', parent: null } };
    return (entry?.[1] as (e: unknown, ...a: unknown[]) => Promise<Result>)(event, ...args);
  };
  const open = async (): Promise<Opened> => {
    const { collection, itemFiles } = await call(IPC.collection.loadDirectory, dir);
    return { collection: collection as Collection, itemFiles: itemFiles ?? {} };
  };
  const save = (collection: Collection, itemFiles: Record<string, string>, view = {}) =>
    call(IPC.collection.saveDirectory, collection, dir, { itemFiles, unreadable: [], ...view });
  const find = ({ items }: Pick<Collection, 'items'>, name: string): CollectionItem => {
    const all = (level: CollectionItem[]): CollectionItem[] =>
      level.flatMap((item) => [item, ...all(item.items ?? [])]);
    const found = all(items).find((item) => item.name === name);
    if (!found) throw new Error(`No item ${name}`);
    return found;
  };
  const withUrl = (collection: Collection, name: string, url: string): Collection => {
    const { id, request } = find(collection, name);
    return updateItem(collection, id, { request: { ...request, url } as typeof request });
  };
  const fresh = (name: string): CollectionItem => ({
    id: `new-${name}`,
    name,
    type: 'request',
    request: {
      id: `new-${name}-r`,
      name,
      type: 'http',
      method: 'GET',
      url: 'https://new.test',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    } as unknown as NonNullable<CollectionItem['request']>,
  });

  beforeEach(async () => {
    h.home = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'save-content-')));
    dir = path.join(h.home, 'shop');
    h.handle.mockClear();
    registerCollectionManagerIPC(() => null);
    await write('opencollection.yml', ROOT);
    await write('hand/01-login.yaml', LOGIN);
    await write('hand/zz.yml', FLOW);
    await write('Get Users.yml', 'info:\n  name: Get Users\n  type: http\nhttp:\n  url: a\n');
    await write('health.yaml', 'info:\n  name: Health\n  type: http\nhttp:\n  url: h\n');
  });
  afterEach(async () => {
    cleanupCollectionWatchers();
    await fsp.rm(h.home, { recursive: true, force: true });
  });

  it('changes the edited file only', async () => {
    const before = await snapshot();
    const { collection, itemFiles } = await open();
    const saved = await save(withUrl(collection, 'Health', 'https://h2.test'), itemFiles);
    expect(saved).toMatchObject({ success: true, rewrittenFiles: ['health.yaml'], itemFiles });
    const { 'health.yaml': health, ...others } = await snapshot();
    expect(health).toContain('https://h2.test');
    const { 'health.yaml': _health, ...othersBefore } = before;
    // Not even a settings file for the folder `hand`, which never had one.
    expect(others).toEqual(othersBefore);
  });

  it('keeps the keys it does not know in an edited request, and their order', async () => {
    const { collection, itemFiles } = await open();
    const saved = await save(withUrl(collection, 'Login', 'https://shop.test/v2'), itemFiles);
    expect(saved.redactions).toBeUndefined();
    expect(await read('hand/01-login.yaml')).toBe(
      [
        'info:',
        '  name: "Login"',
        '  type: "http"',
        '  tags:',
        '    - "auth"',
        '    - "smoke"',
        'http:',
        '  url: "https://shop.test/v2"',
        '  method: "POST"',
        '  auth:',
        '    type: "bearer"',
        '    token: "{{token}}"',
        'docs: "Ask Ann for an account."',
        'settings:',
        '  timeout: 5000',
        '',
      ].join('\n')
    );
  });

  it('writes no second copy after a restart with unsaved edits', async () => {
    const { collection, itemFiles } = await open();
    await save(collection, itemFiles);
    // Added by hand: the manifest does not list it, only the window knows it.
    await write('hand/02-logout.yaml', LOGIN.replace('Login', 'Logout'));
    const loaded = await open();
    cleanupCollectionWatchers();
    const edited = withUrl(loaded.collection, 'Logout', 'https://shop.test/out');
    expect(await save(edited, loaded.itemFiles)).toMatchObject({ success: true });
    expect(Object.keys(await snapshot())).toEqual([
      'Get Users.yml',
      'hand/01-login.yaml',
      'hand/02-logout.yaml',
      'hand/zz.yml',
      'health.yaml',
      'opencollection.yml',
    ]);
    expect(await read('hand/02-logout.yaml')).toContain('https://shop.test/out');
  });

  it('finds the files by name for a window that never noted them', async () => {
    const { collection } = await open();
    cleanupCollectionWatchers();
    const edited = withUrl(collection, 'Login', 'https://shop.test/v2');
    expect(await save(edited, {}, { isOpen: true })).toMatchObject({ success: true });
    const files = await snapshot();
    expect(Object.keys(files)).toHaveLength(5);
    expect(files['hand/01-login.yaml']).toContain('https://shop.test/v2');
  });

  it('gives a renamed request or folder a new name, with its own ending', async () => {
    const { collection, itemFiles } = await open();
    let renamed = updateItem(collection, find(collection, 'Get Users').id, { name: 'List Users' });
    renamed = updateItem(renamed, find(collection, 'hand').id, { name: 'By Hand' });
    const saved = await save(renamed, itemFiles);
    const files = await snapshot();
    expect(Object.keys(files)).toEqual([
      'by-hand/01-login.yaml',
      'by-hand/_folder.yaml',
      'by-hand/zz.yml',
      'health.yaml',
      'list-users.yml',
      'opencollection.yml',
    ]);
    expect(files['by-hand/01-login.yaml']).toBe(LOGIN);
    expect(Object.values(saved.itemFiles ?? {}).sort()).toEqual(
      Object.keys(files).filter((file) => file !== 'opencollection.yml')
    );
  });

  it('keeps its file name when a request moves, unless another file has it', async () => {
    await write('01-login.yml', LOGIN.replace('name: Login', 'name: Another'));
    const { collection, itemFiles } = await open();
    let moved = moveItem(collection, find(collection, 'Login').id, {});
    moved = moveItem(moved, find(collection, 'Flow style').id, {});
    await save(moved, itemFiles);
    const files = Object.keys(await snapshot());
    expect(files).toEqual(expect.arrayContaining(['01-login.yml', 'login.yaml', 'zz.yml']));
    expect(files).not.toContain('hand/01-login.yaml');
  });

  it('writes down the name of a moved folder whose directory needs another one', async () => {
    await write('hand/users/a.yaml', FLOW);
    await write('users/b.yaml', FLOW);
    const { collection, itemFiles } = await open();
    const nested = find(find(collection, 'hand') as Collection, 'users');
    const moved = await save(moveItem(collection, nested.id, {}), itemFiles);
    expect(moved.itemFiles?.[nested.id]).toBe('users-2/_folder.yaml');
    const again = await open();
    const folders = again.collection.items.filter(({ type }) => type === 'folder');
    expect(folders.map(({ name }) => name).sort()).toEqual(['hand', 'users', 'users']);
    // The one that stayed still needs no settings file.
    expect(Object.keys(await snapshot())).not.toContain('users/_folder.yaml');
  });

  it('leaves the others alone when one is deleted or added', async () => {
    const numbered = (name: string, seq: number) =>
      `# ${name}\ninfo:\n  name: ${name}\n  type: http\n  seq: ${seq}\nhttp:\n  url: x\n`;
    await write('n/_folder.yaml', 'info:\n  name: N\n  seq: 9\n');
    for (const [index, name] of ['A', 'B', 'C'].entries()) {
      await write(`n/${name}.yaml`, numbered(name, index + 1));
    }
    const { collection, itemFiles } = await open();
    const folder = find(collection, 'N').id;
    const without = removeItem(collection, find(collection, 'A').id);
    const saved = await save(addItem(without, fresh('D'), folder), itemFiles);
    expect(saved.rewrittenFiles).toEqual(['n/d.yaml']);
    expect(await read('n/B.yaml')).toBe(numbered('B', 2));

    const names = async () => find((await open()).collection, 'N').items?.map(({ name }) => name);
    expect(await names()).toEqual(['B', 'C', 'D']);

    // A new order needs new positions: only that line changes.
    const again = await open();
    const reordered = moveItem(again.collection, find(again.collection, 'C').id, {
      parentId: find(again.collection, 'N').id,
      beforeId: find(again.collection, 'B').id,
    });
    const inFolder = find(reordered, 'N').items?.map(({ name }) => name);
    await save(reordered, again.itemFiles);
    expect(await names()).toEqual(inFolder);
    expect(await read('n/C.yaml')).toMatch(/^# C\n/);
  });

  it('takes a credential out of a file only with an edit, and says so', async () => {
    const literal =
      'info:\n  name: Raw\n  type: http\nhttp:\n  url: x\n  auth:\n    type: bearer\n';
    await write('raw.yaml', `${literal}    token: LITERAL\n`);
    const { collection, itemFiles } = await open();
    const other = await save(withUrl(collection, 'Health', 'https://h2.test'), itemFiles);
    expect(other.redactions).toBeUndefined();
    expect(await read('raw.yaml')).toContain('LITERAL');

    const edited = await save(withUrl(collection, 'Raw', 'https://raw.test'), itemFiles);
    expect(edited.redactions).toEqual({
      credentialsRemovedFrom: ['Raw'],
      addressesBlankedIn: [],
      removedFromFile: ['Raw'],
    });
    expect(await read('raw.yaml')).not.toContain('LITERAL');
  });

  it('removes a credential that the user cleared in the app', async () => {
    await write(
      'opencollection.yml',
      `${ROOT}request:\n  auth: { type: bearer, token: LITERAL }\n`
    );
    const { collection, itemFiles } = await open();
    const cleared = {
      ...collection,
      auth: { type: 'bearer', bearer: { token: '' } },
    } as Collection;
    await save(cleared, itemFiles);
    expect(await read('opencollection.yml')).not.toContain('LITERAL');
  });

  it('keeps the bytes of a file that is not UTF-8, and Windows line ends', async () => {
    const latin1 = Buffer.from(
      '# \xdcbersicht\r\n' + 'info:\r\n  name: L\r\n  type: http\r\nhttp:\r\n  url: x\r\n',
      'latin1'
    );
    await write('latin.yaml', latin1);
    const { collection, itemFiles } = await open();
    await save(withUrl(collection, 'Health', 'https://h2.test'), itemFiles);
    expect(await fsp.readFile(path.join(dir, 'latin.yaml'))).toEqual(latin1);
  });

  it('keeps a root document called opencollection.yaml', async () => {
    await fsp.rename(path.join(dir, 'opencollection.yml'), path.join(dir, 'opencollection.yaml'));
    const { collection, itemFiles } = await open();
    await save({ ...collection, name: 'Shop 2' }, itemFiles);
    expect(Object.keys(await snapshot())).not.toContain('opencollection.yml');
    expect(await read('opencollection.yaml')).toContain('Shop 2');
  });

  it('gives no new request the file that a pull added', async () => {
    const { collection, itemFiles } = await open();
    await save(collection, itemFiles);
    const pulled = 'info:\n  name: Orders\n  type: http\nhttp:\n  url: theirs\n';
    await write('orders.yaml', pulled);
    const saved = await save(addItem(collection, fresh('Orders')), itemFiles);
    expect(saved).toMatchObject({ success: true });
    expect(saved.itemFiles?.['new-Orders']).toBe('orders-2.yaml');
    expect(await read('orders.yaml')).toBe(pulled);
  });

  it('uses no file name that Windows keeps for itself', async () => {
    const { collection, itemFiles } = await open();
    let odd = collection;
    for (const name of ['Con', 'NUL', 'aux.', 'COM1', 'Console']) odd = addItem(odd, fresh(name));
    await save(odd, itemFiles);
    expect(Object.keys(await snapshot())).toEqual(
      expect.arrayContaining([
        'aux-1.yaml',
        'com1-1.yaml',
        'con-1.yaml',
        'console.yaml',
        'nul-1.yaml',
      ])
    );
  });

  it('writes nothing next to the folder, whose parent may be read-only', async () => {
    const parent = path.join(h.home, 'mount');
    await fsp.mkdir(parent);
    await fsp.rename(dir, path.join(parent, 'shop'));
    dir = path.join(parent, 'shop');
    const { collection, itemFiles } = await open();
    const seen = new Set<string>();
    const watcher = (await import('node:fs')).watch(parent, (_event, name) =>
      seen.add(String(name))
    );
    const saved = await save(withUrl(collection, 'Health', 'https://h2.test'), itemFiles);
    await new Promise((resolve) => setTimeout(resolve, 50));
    watcher.close();
    expect(saved).toMatchObject({ success: true });
    expect([...seen].filter((name) => name !== 'shop')).toEqual([]);
    expect(await fsp.readdir(dir)).toContain('.restura-managed-files.json');
    expect((await fsp.readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
