import type { UnreadableFile } from '@shared/opencollection/unreadable-files';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, CollectionItem } from '@/types';
import type { ElectronAPI } from '../../../electron/types/electron-api';

const warning = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { warning, error: vi.fn(), success: vi.fn() } }));

vi.mock('@/features/sync/persistedBindings', () => ({ hasBucketBinding: async () => false }));

import { useCollectionStore } from '../useCollectionStore';
import {
  exportCollectionToFiles,
  loadCollectionFromDirectory,
  revealCollectionFile,
  syncFileCollection,
  useFileCollectionStore,
} from '../useFileCollectionStore';
import { useRequestStore } from '../useRequestStore';

type Collections = ElectronAPI['collections'];
type Loaded = Awaited<ReturnType<Collections['loadFromDirectory']>>;
type Saved = Awaited<ReturnType<Collections['saveToDirectory']>>;

const DIR = '/repo/shop';
const broken = (path: string, kind: UnreadableFile['kind'] = 'yaml'): UnreadableFile => ({
  path,
  kind,
  line: 3,
  reason: 'bad indentation',
});
const item = (id: string, name: string): CollectionItem => ({
  id,
  name,
  type: 'request',
  request: {
    id: `r-${id}`,
    name,
    type: 'http',
    method: 'GET',
    url: `https://${name.toLowerCase()}.test`,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  },
});

const electron = {
  loadFromDirectory: vi.fn<Collections['loadFromDirectory']>(),
  saveToDirectory: vi.fn<Collections['saveToDirectory']>(),
  watchDirectory: vi.fn(async () => ({ success: true })),
  openInExplorer: vi.fn(async (_path: string) => ({ success: true })),
};

/** What the folder holds: item name to file. Every load gives the items new ids. */
let loads = 0;
function disk(files: Record<string, string>, unreadableFiles: UnreadableFile[] = []): Loaded {
  loads += 1;
  const items = Object.keys(files).map((name) => item(`${name}-${loads}`, name));
  return {
    success: true,
    collection: { id: `load-${loads}`, name: 'Shop', items } satisfies Collection,
    itemFiles: Object.fromEntries(items.map(({ id, name }) => [id, files[name] as string])),
    unreadableFiles,
  };
}
const openCollection = () => useCollectionStore.getState().collections[0] as Collection;
const info = () => useFileCollectionStore.getState().fileCollections[openCollection().id]!;
const byName = (name: string) => openCollection().items.find((entry) => entry.name === name)!;
const lastView = () => electron.saveToDirectory.mock.lastCall?.[2];

async function open(result: Loaded) {
  electron.loadFromDirectory.mockResolvedValue(result);
  return loadCollectionFromDirectory(DIR);
}
async function save(result: Partial<Saved> = {}) {
  electron.saveToDirectory.mockResolvedValue({ success: true, ...result });
  return syncFileCollection(openCollection().id);
}
const edit = (name: string, to: string) =>
  useCollectionStore.getState().updateAnyCollectionItem(byName(name).id, { name: to });

describe('files of a folder collection that cannot be read', () => {
  beforeEach(() => {
    (window as unknown as { electron: unknown }).electron = { collections: electron };
    useCollectionStore.setState({ collections: [] });
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    vi.clearAllMocks();
  });
  afterEach(() => {
    delete (window as unknown as { electron?: unknown }).electron;
  });

  it('opens without them, says so once, and clears the notice after the fix', async () => {
    await open(disk({ Orders: 'orders.yaml' }, [broken('users.yaml')]));
    expect(info().unreadableFiles).toHaveLength(1);
    expect(warning).toHaveBeenCalledExactlyOnceWith('A file in "Shop" could not be read', {
      id: expect.any(String),
      description:
        'users.yaml is not valid YAML (line 3): bad indentation. Restura does not change the file.',
    });
    await open(disk({ Orders: 'orders.yaml' }, [broken('users.yaml')]));
    expect(warning).toHaveBeenCalledOnce();
    await open(
      disk(
        { Orders: 'orders.yaml' },
        ['a', 'b', 'users'].map((f) => broken(`${f}.yaml`))
      )
    );
    expect(warning).toHaveBeenLastCalledWith(
      '2 files in "Shop" could not be read',
      expect.anything()
    );
    await open(disk({ Orders: 'orders.yaml', Users: 'users.yaml' }));
    expect(info().unreadableFiles).toEqual([]);
    expect(openCollection().items.map(({ name }) => name)).toEqual(['Orders', 'Users']);
  });

  it('keeps the open tab of a request whose file broke, and links it to the fixed one', async () => {
    await open(disk({ Orders: 'orders.yaml', Users: 'users.yaml' }));
    const users = byName('Users');
    useRequestStore.getState().openTab(users.request as never, { savedRequestId: users.id });
    const tab = () => useRequestStore.getState().tabs.find((t) => t.savedRequestId === users.id);
    await open(disk({ Orders: 'orders.yaml' }, [broken('users.yaml')]));
    expect(byName('Users')).toEqual(users);
    expect(tab()).toMatchObject({ isDirty: false });
    await open(disk({ Orders: 'orders.yaml', Users: 'users.yaml' }));
    expect(byName('Users').id).toBe(users.id);
    expect(tab()).toMatchObject({ isDirty: false });
  });

  it('says when an edit is not on disk because its file cannot be read', async () => {
    await open(disk({ Orders: 'orders.yaml', Users: 'users.yaml' }));
    const users = byName('Users').id;
    const held = { heldItems: [users], unreadableFiles: [broken('users.yaml')] };
    edit('Orders', 'Orders 2');
    useCollectionStore.getState().updateCollection(openCollection().id, { name: 'Shop 2' });
    await save({ ...held, itemFiles: { [users]: 'users.yaml' } });
    // Only other things were edited: the folder is up to date.
    expect(info()).toMatchObject({ syncState: 'synced', itemFiles: { [users]: 'users.yaml' } });

    edit('Users', 'Users 2');
    expect(await save(held)).toMatchObject({ success: true });
    expect(info().syncState).toBe('modified');
    expect(warning).toHaveBeenLastCalledWith('Not saved: "Users 2"', expect.anything());
    // Still not saved the next time.
    await save(held);
    expect(info().syncState).toBe('modified');
    // Main may write it once the file can be read: the user's version, by choice.
    expect(lastView()).toEqual({ itemFiles: { [users]: 'users.yaml' }, unreadable: [] });
  });

  it('counts a held request as unsaved when it cannot tell', async () => {
    const collection: Collection = { id: 'old', name: 'Shop', items: [item('u', 'Users')] };
    useCollectionStore.setState({ collections: [collection] });
    useFileCollectionStore.getState().registerFileCollection('old', DIR);
    await save({ heldItems: ['u', 'deleted'], unreadableFiles: [broken('users.yaml')] });
    expect(info().syncState).toBe('modified');
    await save({ heldItems: ['u'], unreadableFiles: [broken('users.yaml')] });
    expect(info().syncState).toBe('modified');
  });

  it('spares a fixed file it never showed, then loads it once the edits are saved', async () => {
    await open(disk({ Orders: 'orders.yaml' }, [broken('users.yaml')]));
    edit('Orders', 'Orders 2');
    electron.loadFromDirectory.mockResolvedValue(
      disk({ 'Orders 2': 'orders-2.yaml', Users: 'users.yaml' })
    );
    await save({ unreadableFiles: [broken('users.yaml', 'not-loaded')] });
    expect(lastView()?.unreadable).toEqual(['users.yaml']);
    expect(openCollection().items.map(({ name }) => name)).toEqual(['Orders 2', 'Users']);
    expect(info()).toMatchObject({ syncState: 'synced', unreadableFiles: [] });
  });

  it('leaves loading it to the user while secrets exist only in this window', async () => {
    await open(disk({ Orders: 'orders.yaml' }));
    useCollectionStore.getState().updateCollection(openCollection().id, {
      auth: { type: 'bearer', bearer: { token: 'only-here' } },
    });
    electron.loadFromDirectory.mockClear();
    await save({ unreadableFiles: [broken('users.yaml', 'not-loaded')] });
    expect(electron.loadFromDirectory).not.toHaveBeenCalled();
    expect(info().unreadableFiles).toMatchObject([{ kind: 'not-loaded' }]);
  });

  it('lists an unreadable root document next to the others and keeps the collection', async () => {
    await open(disk({ Orders: 'orders.yaml' }, [broken('users.yaml')]));
    const root = broken('opencollection.yml');
    const failed = { success: false, error: 'no', unreadableFiles: [root] };
    expect(await open(failed)).toMatchObject({ success: false, error: 'no' });
    expect(info().unreadableFiles?.map(({ path }) => path)).toEqual([
      'users.yaml',
      'opencollection.yml',
    ]);
    expect(openCollection().items).toHaveLength(1);
    edit('Orders', 'Orders 2');
    expect(await save(failed)).toMatchObject({ success: false });
    expect(info()).toMatchObject({ syncState: 'error', hasUnsavedChanges: true });
    expect(info().unreadableFiles).toHaveLength(2);
  });

  it('remembers the files over a restart, and drops a damaged record', () => {
    const { partialize, merge } = useFileCollectionStore.persist.getOptions();
    const current = useFileCollectionStore.getState();
    const status = { itemFiles: { a: 'a.yaml' }, unreadableFiles: [broken('users.yaml')] };
    const row = (extra: object) => ({
      collectionId: 'c',
      directoryPath: DIR,
      syncState: 'synced' as const,
      lastSynced: 1,
      isWatching: true,
      ...extra,
    });
    const restored = (extra: object) =>
      merge?.(partialize?.({ ...current, fileCollections: { c: row(extra) } }), current)
        .fileCollections.c;
    expect(restored(status)).toMatchObject(status);
    expect(restored({ itemFiles: { a: 5 } })).not.toHaveProperty('itemFiles');
    expect(restored({})).not.toHaveProperty('unreadableFiles');
  });

  it('knows the files of a collection it just saved to a folder', async () => {
    useCollectionStore.setState({
      collections: [{ id: 'new', name: 'Shop', items: [item('o', 'Orders')] }],
    });
    electron.saveToDirectory.mockResolvedValue({
      success: true,
      itemFiles: { o: 'orders.yaml' },
      unreadableFiles: [],
    });
    await exportCollectionToFiles('new', DIR);
    expect(info().itemFiles).toEqual({ o: 'orders.yaml' });
    useFileCollectionStore.getState().unregisterFileCollection('new');
    useFileCollectionStore.getState().setFolderStatus('new', {});
    expect(useFileCollectionStore.getState().fileCollections).toEqual({});
  });

  it('shows a file in the file manager of the system', async () => {
    expect(await revealCollectionFile('none', 'a.yaml')).toMatchObject({ success: false });
    await open(disk({}));
    await revealCollectionFile(openCollection().id, 'users/a.yaml');
    expect(electron.openInExplorer).toHaveBeenCalledWith(`${DIR}/users/a.yaml`);
  });
});
