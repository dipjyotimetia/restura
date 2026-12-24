import { beforeEach, describe, expect, it, vi } from 'vitest';

const collections = vi.hoisted(() => ({
  current: { id: 'c1', name: 'C', items: [] } as Record<string, unknown> | undefined,
  updateCollection: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));
vi.mock('../../useCollectionStore', () => ({
  useCollectionStore: {
    getState: () => ({
      getCollectionById: () => collections.current,
      updateCollection: collections.updateCollection,
    }),
  },
}));

import type { GitMergeConflictDetail } from '@shared/git-types';
import { toast } from 'sonner';
import type { ConflictState, FileCollectionInfo } from '../../useFileCollectionStore';
import { useSettingsStore } from '../../useSettingsStore';
import {
  createFolderSyncActions,
  FOLDER_SYNC_CONFLICT_ID,
  localSecretsMessage,
} from '../folderSyncActions';

const syncConflict = (id: string, path = `${id}.yml`) =>
  ({ id, path }) as unknown as GitMergeConflictDetail;

function setup(info: Partial<FileCollectionInfo> = {}, conflicts: ConflictState[] = []) {
  const fileInfo: FileCollectionInfo = {
    collectionId: 'c1',
    directoryPath: '/col',
    syncState: 'synced',
    lastSynced: 0,
    isWatching: true,
    ...info,
  };
  const store = {
    fileCollections: { c1: fileInfo } as Record<string, FileCollectionInfo>,
    conflicts,
    addConflict: vi.fn(),
    removeConflict: vi.fn(),
    updateSyncState: vi.fn(),
    markUnsavedChanges: vi.fn(),
    setFolderSyncError: vi.fn(),
    setFolderStatus: vi.fn(),
  };
  const electron: Record<string, ReturnType<typeof vi.fn>> = {
    resolveSyncConflict: vi.fn(async () => ({ success: true, remaining: 0 })),
    mergeExternal: vi.fn(async () => ({ success: true, status: 'unchanged' })),
  };
  const reload = vi.fn(async () => ({ success: true }));
  let electronApi: unknown = electron;
  const actions = createFolderSyncActions({
    getElectron: () => electronApi as never,
    getFileStore: () => store,
    reload,
  });
  return {
    actions,
    electron,
    reload,
    store,
    info: fileInfo,
    setElectron: (next: unknown) => {
      electronApi = next;
    },
  };
}

const folderConflict = (syncConflicts: GitMergeConflictDetail[]): ConflictState =>
  ({
    collectionId: 'c1',
    itemId: FOLDER_SYNC_CONFLICT_ID,
    itemName: 'x',
    filePath: '/col',
    localModified: 0,
    externalModified: 0,
    syncConflicts,
  }) as unknown as ConflictState;

const dirtyConflict = (): ConflictState =>
  ({
    collectionId: 'c1',
    itemName: 'users.yml',
    filePath: '/col/users.yml',
    localModified: 0,
    externalModified: 5,
    message: 'x',
  }) as unknown as ConflictState;

async function withSyncOn<T>(fn: () => Promise<T>): Promise<T> {
  const previous = useSettingsStore.getState().settings;
  useSettingsStore.setState({ settings: { ...previous, collectionSync: { enabled: true } } });
  try {
    return await fn();
  } finally {
    useSettingsStore.setState({ settings: previous });
  }
}

beforeEach(() => {
  collections.current = { id: 'c1', name: 'C', items: [] };
  collections.updateCollection.mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('localSecretsMessage', () => {
  it('words the dialog for git, folder sync and plain reloads', () => {
    expect(localSecretsMessage('git', true)).toMatch(/Git already changed the files/);
    expect(localSecretsMessage('external', true)).toMatch(/archives the external change/);
    expect(localSecretsMessage('external', false)).toMatch(
      /Keep local overwrites the external change/
    );
  });
});

describe('applyFolderSyncSetting', () => {
  it('does nothing without a main process', async () => {
    const { actions, setElectron, store } = setup();
    setElectron(null);
    await actions.applyFolderSyncSetting();
    expect(store.updateSyncState).not.toHaveBeenCalled();
  });

  it('skips collections that are not watched', () =>
    withSyncOn(async () => {
      const { actions, electron, info } = setup({ isWatching: false });
      electron.setFolderSync = vi.fn(async () => ({ success: true }));
      await actions.applyFolderSyncSetting();
      expect(electron.setFolderSync).not.toHaveBeenCalled();
      expect(info.isWatching).toBe(false);
    }));

  it('turning sync off clears the folder conflict and returns a conflicted clean collection to synced', async () => {
    const { actions, electron, store } = setup({ syncState: 'conflict' }, [
      folderConflict([syncConflict('a')]),
    ]);
    electron.setFolderSync = vi.fn(async () => ({ success: false, error: 'ignored when off' }));
    await actions.applyFolderSyncSetting();
    expect(electron.setFolderSync).toHaveBeenCalledWith('/col', false, false);
    expect(store.removeConflict).toHaveBeenCalledWith('c1', FOLDER_SYNC_CONFLICT_ID);
    expect(store.updateSyncState).toHaveBeenCalledWith('c1', 'synced');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('keeps a dirty collection modified when its folder conflict is cleared', async () => {
    const { actions, electron, store } = setup({ syncState: 'conflict', hasUnsavedChanges: true }, [
      folderConflict([syncConflict('a')]),
    ]);
    electron.setFolderSync = vi.fn(async () => ({ success: true }));
    await actions.applyFolderSyncSetting();
    expect(store.updateSyncState).toHaveBeenCalledWith('c1', 'modified');
  });

  it('leaves the state alone when another (non-folder) conflict is still open', async () => {
    const { actions, electron, store } = setup({ syncState: 'conflict' }, [
      folderConflict([syncConflict('a')]),
      dirtyConflict(),
    ]);
    electron.setFolderSync = vi.fn(async () => ({ success: true }));
    await actions.applyFolderSyncSetting();
    expect(store.removeConflict).toHaveBeenCalled();
    expect(store.updateSyncState).not.toHaveBeenCalled();
  });

  it('clearing an enable failure keeps a modified collection modified', () =>
    withSyncOn(async () => {
      const reason = 'Folder sync is off for this collection: bad';
      const { actions, electron, store } = setup({
        syncState: 'error',
        error: reason,
        folderSyncError: reason,
        hasUnsavedChanges: true,
      } as Partial<FileCollectionInfo>);
      electron.setFolderSync = vi.fn(async () => undefined);
      await actions.applyFolderSyncSetting();
      expect(store.setFolderSyncError).toHaveBeenCalledWith('c1', undefined);
      expect(store.updateSyncState).toHaveBeenCalledWith('c1', 'modified');
    }));

  it('clearing an enable failure does not touch an unrelated error state', () =>
    withSyncOn(async () => {
      const { actions, electron, store } = setup({
        syncState: 'error',
        error: 'disk full',
        folderSyncError: 'Folder sync is off for this collection: bad',
      } as Partial<FileCollectionInfo>);
      electron.setFolderSync = vi.fn(async () => ({ success: true }));
      await actions.applyFolderSyncSetting();
      expect(store.setFolderSyncError).toHaveBeenCalledWith('c1', undefined);
      expect(store.updateSyncState).not.toHaveBeenCalled();
    }));
});

describe('reportEnableFailure', () => {
  it('announces at once with a fallback reason and uses the passed info when the store lost it', () => {
    const { actions, store, info } = setup();
    delete store.fileCollections.c1;
    const reason = actions.reportEnableFailure(info);
    expect(reason).toBe('Folder sync is off for this collection: unknown error');
    expect(store.updateSyncState).toHaveBeenCalledWith('c1', 'error', reason);
    expect(toast.error).toHaveBeenCalledWith(reason, expect.anything());
  });
});

describe('showFolderSyncConflicts', () => {
  it('names a single file, counts several, and clears on none', () => {
    const { actions, store, info } = setup({}, [folderConflict([syncConflict('a')])]);
    actions.showFolderSyncConflicts(info, [syncConflict('a', 'users.yml')]);
    expect(store.addConflict.mock.calls.at(-1)?.[0]).toMatchObject({ itemName: 'users.yml' });
    actions.showFolderSyncConflicts(info, [syncConflict('a'), syncConflict('b')]);
    expect(store.addConflict.mock.calls.at(-1)?.[0]).toMatchObject({ itemName: '2 files' });
    expect(store.updateSyncState).toHaveBeenCalledWith('c1', 'conflict');
    actions.showFolderSyncConflicts(info, []);
    expect(store.removeConflict).toHaveBeenCalledWith('c1', FOLDER_SYNC_CONFLICT_ID);
  });

  it('falls back to "file" when the single conflict has no path', () => {
    const { actions, store, info } = setup();
    actions.showFolderSyncConflicts(info, [{ id: 'a' } as unknown as GitMergeConflictDetail]);
    expect(store.addConflict.mock.calls.at(-1)?.[0]).toMatchObject({ itemName: 'file' });
  });
});

describe('resolveFolderSyncConflict', () => {
  const choice = { conflictId: 'a', kind: 'choice' as const, choice: 'incoming' as const };

  it('is unavailable without main or for an unknown collection', async () => {
    const { actions, setElectron } = setup();
    expect(await actions.resolveFolderSyncConflict('nope', choice)).toBe(
      'Folder sync is not available'
    );
    setElectron({});
    expect(await actions.resolveFolderSyncConflict('c1', choice)).toBe(
      'Folder sync is not available'
    );
  });

  it('returns main errors, with a fallback', async () => {
    const { actions, electron } = setup();
    electron.resolveSyncConflict?.mockResolvedValueOnce({ success: false, error: 'locked' });
    expect(await actions.resolveFolderSyncConflict('c1', choice)).toBe('locked');
    electron.resolveSyncConflict?.mockResolvedValueOnce({ success: false });
    expect(await actions.resolveFolderSyncConflict('c1', choice)).toBe('Resolve failed');
  });

  it('keeps showing the conflicts that remain', async () => {
    const { actions, electron, store, reload } = setup({}, [
      folderConflict([syncConflict('a'), syncConflict('b', 'b.yml')]),
    ]);
    electron.resolveSyncConflict?.mockResolvedValueOnce({ success: true, remaining: 1 });
    expect(await actions.resolveFolderSyncConflict('c1', choice)).toBeNull();
    expect(store.addConflict.mock.calls.at(-1)?.[0]).toMatchObject({
      itemName: 'b.yml',
      syncConflicts: [syncConflict('b', 'b.yml')],
    });
    expect(reload).not.toHaveBeenCalled();
  });

  it('reports a failed reload, with a fallback message', async () => {
    const { actions, reload } = setup({}, [folderConflict([syncConflict('a')])]);
    reload.mockResolvedValueOnce({ success: false, error: 'parse error' } as never);
    expect(await actions.resolveFolderSyncConflict('c1', choice)).toBe('parse error');
    reload.mockResolvedValueOnce({ success: false } as never);
    expect(await actions.resolveFolderSyncConflict('c1', choice)).toBe('Reload failed');
  });

  it('raises the keep-local choice when a dirty merge after resolving needs it', async () => {
    const { actions, electron, store } = setup({ syncState: 'modified' });
    electron.mergeExternal?.mockResolvedValueOnce({ success: false });
    expect(await actions.resolveFolderSyncConflict('c1', choice)).toBeNull();
    expect(store.addConflict).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/col', itemName: 'col' })
    );
  });
});

describe('reopenDirectory', () => {
  it('loads a folder that is not open', async () => {
    const { actions, reload } = setup();
    await actions.reopenDirectory('/elsewhere');
    expect(reload).toHaveBeenCalledWith('/elsewhere');
  });

  it('loads a folder whose collection is gone', async () => {
    const { actions, reload } = setup();
    collections.current = undefined;
    await actions.reopenDirectory('/col');
    expect(reload).toHaveBeenCalledWith('/col');
  });

  it('reloads a clean folder through the guard and returns the collection', async () => {
    const { actions, reload } = setup();
    expect(await actions.reopenDirectory('/col')).toEqual({
      success: true,
      collection: collections.current,
    });
    expect(reload).toHaveBeenCalledWith('/col');
  });

  it('returns a failed guarded reload', async () => {
    const { actions, reload } = setup();
    reload.mockResolvedValueOnce({ success: false, error: 'bad' } as never);
    expect(await actions.reopenDirectory('/col')).toEqual({ success: false, error: 'bad' });
  });

  it('raises the keep-local choice for unsaved edits, but not over an open conflict', async () => {
    const dirty = setup({ syncState: 'modified' });
    await dirty.actions.reopenDirectory('/col');
    expect(dirty.store.addConflict).toHaveBeenCalledTimes(1);
    expect(dirty.reload).not.toHaveBeenCalled();

    const conflicted = setup({ syncState: 'conflict', hasUnsavedChanges: true });
    await conflicted.actions.reopenDirectory('/col');
    expect(conflicted.store.addConflict).not.toHaveBeenCalled();
  });

  it('reports a collection that disappeared during the reload', async () => {
    const { actions, reload } = setup();
    reload.mockImplementationOnce(async () => {
      collections.current = undefined;
      return { success: true };
    });
    expect(await actions.reopenDirectory('/col')).toEqual({
      success: false,
      error: 'Failed to load collection',
    });
  });
});

describe('applyGitChange', () => {
  it('reloads a clean collection', async () => {
    const { actions, reload, info } = setup();
    expect(await actions.applyGitChange(info)).toEqual({ success: true });
    expect(reload).toHaveBeenCalledWith('/col');
  });

  it('merges unsaved edits in memory when folder sync is on', () =>
    withSyncOn(async () => {
      const { actions, store, info } = setup({ syncState: 'modified' });
      expect(await actions.applyGitChange(info)).toEqual({ success: true });
      expect(store.addConflict).not.toHaveBeenCalled();
    }));

  it('raises the git conflict when the merge fails', () =>
    withSyncOn(async () => {
      const { actions, electron, store, info } = setup({ syncState: 'modified' });
      electron.mergeExternal?.mockRejectedValueOnce(new Error('ipc'));
      await actions.applyGitChange(info);
      expect(store.addConflict.mock.calls.at(-1)?.[0]).toMatchObject({ origin: 'git' });
    }));

  it('raises the git conflict without merging when folder sync is off', async () => {
    const { actions, electron, store, info } = setup({ syncState: 'modified' });
    await actions.applyGitChange(info);
    expect(electron.mergeExternal).not.toHaveBeenCalled();
    expect(store.addConflict.mock.calls.at(-1)?.[0]).toMatchObject({ origin: 'git' });
  });

  it('does not merge over an open conflict', () =>
    withSyncOn(async () => {
      const { actions, electron, info } = setup({ syncState: 'modified' }, [dirtyConflict()]);
      await actions.applyGitChange(info);
      expect(electron.mergeExternal).not.toHaveBeenCalled();
    }));
});

describe('mergeExternalIntoDirty', () => {
  it('gives up after repeated stale merges', async () => {
    const { actions, electron, info } = setup({ syncState: 'modified' });
    electron.mergeExternal = vi.fn(async () => {
      // The renderer changes on every attempt, so each merge is stale.
      collections.current = { id: 'c1', name: 'C', items: [] };
      return { success: true, status: 'merged', collection: { id: 'x', name: 'M', items: [] } };
    });
    expect(await actions.mergeExternalIntoDirty(info)).toBe('manual');
    expect(electron.mergeExternal).toHaveBeenCalledTimes(3);
    expect(collections.updateCollection).not.toHaveBeenCalled();
  });

  it('is manual without a merge API or a collection', async () => {
    const { actions, info, setElectron } = setup({ syncState: 'modified' });
    setElectron({});
    expect(await actions.mergeExternalIntoDirty(info)).toBe('manual');
  });

  it('tolerates a failed merge ack', async () => {
    const { actions, electron, info } = setup({ syncState: 'modified' });
    electron.mergeExternal = vi.fn(async () => ({
      success: true,
      status: 'merged',
      mergeId: 'm1',
      collection: { id: 'x', name: 'M', items: [] },
    }));
    electron.ackMergeExternal = vi.fn(async () => {
      throw new Error('gone');
    });
    expect(await actions.mergeExternalIntoDirty(info)).toBe('merged');
    expect(electron.ackMergeExternal).toHaveBeenCalledWith('/col', 'm1');
  });
});
