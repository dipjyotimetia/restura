import { unknownAuthType } from '@shared/collections/postman/auth-guard';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection } from '@/types';
import type { ElectronAPI } from '../../../electron/types/electron-api';

vi.mock('sonner', () => ({ toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/sync/persistedBindings', () => ({ hasBucketBinding: async () => false }));

import { FIND_FOLDER_FIRST } from '../lib/conflictState';
import { saveUnsavedAt } from '../lib/fileCollectionSave';
import { hideConflict, showConflicts } from '../lib/folderConflicts';
import { openFolder, relinkFolder } from '../lib/relinkFolder';
import { useCollectionStore } from '../useCollectionStore';
import {
  cleanupFileCollectionWatcher,
  initFileCollectionWatcher,
  loadCollectionFromDirectory,
  restoreFileCollectionWatchers,
  syncFileCollection,
  useFileCollectionStore,
} from '../useFileCollectionStore';

type Collections = ElectronAPI['collections'];
const DIR = '/repo/shop';
const GONE = { success: false as const, missing: true as const, error: 'The folder is missing' };

let fileChanged: Parameters<Collections['onFileChanged']>[0];
const electron = {
  loadFromDirectory: vi.fn<Collections['loadFromDirectory']>(),
  saveToDirectory: vi.fn<Collections['saveToDirectory']>(),
  watchDirectory: vi.fn<Collections['watchDirectory']>(),
  unwatchDirectory: vi.fn(async () => ({ success: true })),
  onFileChanged: vi.fn((callback: typeof fileChanged) => {
    fileChanged = callback;
    return () => {};
  }),
};

let loads = 0;
const onDisk = (extra: Partial<Collection> = {}) => {
  loads += 1;
  return {
    success: true,
    collection: { id: `load-${loads}`, name: 'Shop', items: [], ...extra } as Collection,
  };
};
const store = () => useFileCollectionStore.getState();
const collection = () => useCollectionStore.getState().collections[0] as Collection;
const info = () => store().fileCollections[collection().id];
const edit = (name: string) =>
  useCollectionStore.getState().updateCollection(collection().id, { name });
const change = (type: 'modified' | 'deleted', filePath: string) =>
  fileChanged({ type, filePath, directoryPath: DIR });

describe('a folder collection that cannot be saved right now', () => {
  beforeEach(async () => {
    (window as unknown as { electron: unknown }).electron = { collections: electron };
    useCollectionStore.setState({ collections: [] });
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    vi.clearAllMocks();
    electron.loadFromDirectory.mockImplementation(async () => onDisk());
    electron.saveToDirectory.mockResolvedValue({ success: true });
    electron.watchDirectory.mockResolvedValue({ success: true });
    await loadCollectionFromDirectory(DIR);
    initFileCollectionWatcher();
  });
  afterEach(() => {
    cleanupFileCollectionWatcher();
    delete (window as unknown as { electron?: unknown }).electron;
  });

  describe('because the files changed too', () => {
    beforeEach(() => {
      edit('Mine');
      change('modified', `${DIR}/health.yaml`);
    });

    it('keeps the question when its dialog is closed, and saves over nothing', async () => {
      hideConflict(store().conflicts[0]!);
      expect(store().conflicts).toMatchObject([{ hidden: true }]);
      expect(info()?.syncState).toBe('conflict');
      expect(await syncFileCollection(collection().id)).toMatchObject({ success: false });
      expect(electron.saveToDirectory).not.toHaveBeenCalled();
      showConflicts(collection().id);
      expect(store().conflicts).toMatchObject([{ hidden: false }]);
    });

    it('asks again when another change comes in', () => {
      const [first] = store().conflicts;
      hideConflict(first!);
      change('modified', `${DIR}/other.yaml`);
      expect(store().conflicts).toHaveLength(1);
      expect(store().conflicts[0]?.hidden).toBeUndefined();
      // Closing a dialog that was answered meanwhile does not hide the new question.
      hideConflict(first!);
      expect(store().conflicts[0]?.hidden).toBeUndefined();
    });
  });

  describe('because the folder is gone', () => {
    it('says so when it is moved while open, and asks nothing about versions', async () => {
      edit('Mine');
      change('deleted', `${DIR}/health.yaml`);
      expect(store().conflicts).toHaveLength(1);
      change('deleted', DIR);
      expect(store().conflicts).toEqual([]);
      expect(info()).toMatchObject({ folderMissing: true, hasUnsavedChanges: true });
      change('deleted', `${DIR}/late.yaml`);
      expect(store().conflicts).toEqual([]);
    });

    it.each([
      ['a reload', () => change('modified', `${DIR}/a.yaml`), false],
      ['a save', () => void syncFileCollection(collection().id), true],
      ['a start', () => void restoreFileCollectionWatchers(), false],
    ])('finds out by %s', async (_name, act, isUnsaved) => {
      electron.loadFromDirectory.mockResolvedValue(GONE);
      electron.saveToDirectory.mockResolvedValue(GONE);
      act();
      await vi.waitFor(() => expect(info()?.folderMissing).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(info()).toMatchObject({ syncState: 'error', error: 'The folder is missing' });
      expect(info()?.hasUnsavedChanges === true).toBe(isUnsaved);
      expect(collection().name).toBe('Shop');
    });

    it('finds out at a start with unsaved edits, instead of asking which version to keep', async () => {
      edit('Mine');
      electron.watchDirectory.mockResolvedValue(GONE);
      await restoreFileCollectionWatchers();
      expect(store().conflicts).toEqual([]);
      expect(info()).toMatchObject({ folderMissing: true, hasUnsavedChanges: true });
    });

    it('goes on in the new place, with the same collection', async () => {
      store().markFolderMissing(collection().id);
      const { id } = collection();
      expect(await relinkFolder(id, '/repo/moved')).toBeNull();
      expect(electron.unwatchDirectory).toHaveBeenCalledWith(DIR);
      expect(useCollectionStore.getState().collections).toHaveLength(1);
      expect(collection().id).toBe(id);
      expect(info()).toMatchObject({
        directoryPath: '/repo/moved',
        syncState: 'synced',
        isWatching: true,
      });
      expect(info()?.folderMissing).toBeFalsy();
    });

    it('asks about unsaved edits there, and keeps them until then', async () => {
      edit('Mine');
      store().markFolderMissing(collection().id);
      expect(await relinkFolder(collection().id, DIR)).toBeNull();
      expect(electron.unwatchDirectory).not.toHaveBeenCalled();
      expect(collection().name).toBe('Mine');
      expect(store().conflicts).toMatchObject([{ unsavedOnly: true }]);
      expect(info()?.isWatching).toBe(true);
    });

    it('saves nothing when it is back until it was looked at again: others may have edited it', async () => {
      edit('Mine');
      change('modified', `${DIR}/health.yaml`);
      change('deleted', DIR);
      expect(await syncFileCollection(collection().id)).toEqual({
        success: false,
        error: FIND_FOLDER_FIRST,
      });
      expect(await saveUnsavedAt(DIR)).toBe(FIND_FOLDER_FIRST);
      expect(electron.saveToDirectory).not.toHaveBeenCalled();
      expect(info()).toMatchObject({ folderMissing: true, hasUnsavedChanges: true });

      expect(await relinkFolder(collection().id, DIR)).toBeNull();
      expect(store().conflicts).toHaveLength(1);
      expect(await syncFileCollection(collection().id)).toMatchObject({ success: false });
      expect(electron.saveToDirectory).not.toHaveBeenCalled();
    });

    it('stays missing, with its edits unsaved, when a save ends after it went', async () => {
      let finish = (_: { success: true }) => {};
      electron.saveToDirectory.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const saving = syncFileCollection(collection().id);
      edit('Later');
      change('deleted', DIR);
      finish({ success: true });
      await saving;
      expect(info()).toMatchObject({ folderMissing: true, hasUnsavedChanges: true });
    });

    it('asks about unsaved edits when it is opened again instead', async () => {
      edit('Mine');
      store().markFolderMissing(collection().id);
      electron.loadFromDirectory.mockResolvedValueOnce(GONE);
      expect(await openFolder(DIR)).toEqual({ success: false, error: GONE.error });
      expect(info()?.folderMissing).toBe(true);

      expect(await openFolder(DIR)).toMatchObject({ success: true });
      expect(collection().name).toBe('Mine');
      expect(store().conflicts).toMatchObject([{ unsavedOnly: true }]);
      expect(info()).toMatchObject({ folderMissing: false, isWatching: true });
    });

    it('uses no folder that is open already, or holds no collection', async () => {
      store().markFolderMissing(collection().id);
      store().registerFileCollection('other', '/repo/other');
      expect(await relinkFolder(collection().id, '/repo/other')).toMatch(/already open/);
      electron.loadFromDirectory.mockResolvedValue({ success: false, error: 'No root document' });
      expect(await relinkFolder(collection().id, '/repo/empty')).toBe('No root document');
      electron.loadFromDirectory.mockResolvedValue({ success: false });
      expect(await relinkFolder(collection().id, '/repo/empty')).toBe('Could not read the folder');
      expect(info()).toMatchObject({ directoryPath: DIR, folderMissing: true });
      expect(await relinkFolder('nobody', DIR)).toBe('Not a file collection');
    });

    it('says when the folder disappears again on the way', async () => {
      store().markFolderMissing(collection().id);
      electron.loadFromDirectory.mockResolvedValueOnce(onDisk()).mockResolvedValue(GONE);
      expect(await relinkFolder(collection().id, DIR)).toBe('The folder is missing');
      store().markFolderMissing('nobody');
    });
  });

  it('does not claim that files changed when only its own edits were left unsaved', async () => {
    edit('Mine');
    await restoreFileCollectionWatchers();
    expect(store().conflicts).toMatchObject([{ unsavedOnly: true }]);
    expect(store().conflicts[0]?.message).toContain('Restura closed before they were saved');
    change('modified', `${DIR}/health.yaml`);
    expect(store().conflicts).toHaveLength(1);
    expect(store().conflicts[0]?.message).toContain('the files there changed too');
  });

  it('loads the settings of a folder that were fixed, once the edits are saved', async () => {
    const folder = { id: 'f', name: 'team', type: 'folder' as const, items: [] };
    const _postman = { auth: { type: unknownAuthType('team/_folder.yaml') } };
    useCollectionStore
      .getState()
      .updateCollection(collection().id, { items: [{ ...folder, _postman }] } as never);
    electron.loadFromDirectory.mockResolvedValue(onDisk({ items: [folder] }));
    electron.loadFromDirectory.mockClear();
    expect(await syncFileCollection(collection().id)).toMatchObject({ success: true });
    expect(electron.loadFromDirectory).toHaveBeenCalledOnce();
    await syncFileCollection(collection().id);
    expect(electron.loadFromDirectory).toHaveBeenCalledOnce();
  });
});
