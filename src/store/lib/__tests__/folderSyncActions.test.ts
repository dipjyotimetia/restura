import { beforeEach, describe, expect, it, vi } from 'vitest';

const collections = vi.hoisted(() => ({
  current: { id: 'c1', name: 'C', items: [] } as Record<string, unknown>,
  updateCollection: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../useCollectionStore', () => ({
  useCollectionStore: {
    getState: () => ({
      getCollectionById: () => collections.current,
      updateCollection: collections.updateCollection,
    }),
  },
}));

import type { ConflictState, FileCollectionInfo } from '../../useFileCollectionStore';
import { createFolderSyncActions, FOLDER_SYNC_CONFLICT_ID } from '../folderSyncActions';

function setup(info: Partial<FileCollectionInfo>) {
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
    conflicts: [
      {
        collectionId: 'c1',
        itemId: FOLDER_SYNC_CONFLICT_ID,
        itemName: 'users.yml',
        filePath: '/col',
        localModified: 0,
        externalModified: 0,
        syncConflicts: [{ id: 'x' }],
      } as unknown as ConflictState,
    ],
    addConflict: vi.fn(),
    removeConflict: vi.fn(),
    updateSyncState: vi.fn(),
  };
  const electron = {
    resolveSyncConflict: vi.fn(async () => ({ success: true, remaining: 0 })),
    mergeExternal: vi.fn(async () => ({
      success: true,
      status: 'merged',
      collection: { id: 'other', name: 'Merged', items: [] },
    })),
  };
  const reload = vi.fn(async () => ({ success: true }));
  const actions = createFolderSyncActions({
    getElectron: () => electron as never,
    getFileStore: () => store,
    reload,
  });
  return { actions, electron, reload, store };
}

describe('folder sync renderer actions', () => {
  beforeEach(() => collections.updateCollection.mockClear());

  it('resolving while the collection has unsaved edits merges in memory instead of reloading', async () => {
    const { actions, electron, reload, store } = setup({ syncState: 'modified' });
    const error = await actions.resolveFolderSyncConflict('c1', {
      conflictId: 'x',
      kind: 'choice',
      choice: 'incoming',
    });
    expect({
      error,
      reloaded: reload.mock.calls.length,
      merged: electron.mergeExternal.mock.calls.length,
      applied: collections.updateCollection.mock.calls.length,
      state: store.updateSyncState.mock.calls.at(-1),
    }).toMatchInlineSnapshot(`
      {
        "applied": 1,
        "error": null,
        "merged": 1,
        "reloaded": 0,
        "state": [
          "c1",
          "modified",
        ],
      }
    `);
  });

  it('resolving on a clean collection reloads from disk', async () => {
    const { actions, electron, reload } = setup({ syncState: 'synced' });
    await actions.resolveFolderSyncConflict('c1', {
      conflictId: 'x',
      kind: 'choice',
      choice: 'incoming',
    });
    expect([reload.mock.calls.length, electron.mergeExternal.mock.calls.length]).toEqual([1, 0]);
  });

  it('overlapping unsaved edits are not merged silently', async () => {
    const { actions, electron } = setup({ syncState: 'modified' });
    electron.mergeExternal.mockResolvedValueOnce({
      success: true,
      status: 'conflicts',
      collection: undefined as never,
    });
    const error = await actions.resolveFolderSyncConflict('c1', {
      conflictId: 'x',
      kind: 'choice',
      choice: 'incoming',
    });
    expect(error).toMatch(/unsaved edits/);
    expect(collections.updateCollection).not.toHaveBeenCalled();
  });

  it('dirty renderer with an inline token: the adopted merge keeps the in-memory secret', async () => {
    const { actions, electron } = setup({ syncState: 'modified' });
    collections.current = {
      id: 'c1',
      name: 'C',
      items: [
        {
          id: 'i1',
          name: 'U',
          type: 'request',
          request: {
            id: 'r1',
            name: 'U',
            method: 'GET',
            url: 'https://x.test',
            headers: [{ id: 'h1', key: 'Authorization', value: 'Bearer secret', enabled: true }],
            auth: { type: 'bearer', bearer: { token: 'inline-token' } },
          },
        },
      ],
    };
    const merged = structuredClone(collections.current) as {
      items: Array<{ request: Record<string, unknown> }>;
    };
    const request = merged.items[0]?.request as Record<string, unknown>;
    request.method = 'POST';
    request.headers = [{ id: 'h1', key: 'Authorization', value: '', enabled: true }];
    request.auth = { type: 'bearer', bearer: { token: '' } };
    electron.mergeExternal.mockResolvedValueOnce({
      success: true,
      status: 'merged',
      collection: merged as never,
    });
    expect(
      await actions.resolveFolderSyncConflict('c1', { conflictId: 'x', kind: 'keep-both' })
    ).toBeNull();
    const applied = collections.updateCollection.mock.calls.at(-1)?.[1] as {
      items: Array<{ request: Record<string, unknown> }>;
    };
    expect(applied.items[0]?.request).toMatchObject({
      method: 'POST',
      headers: [{ id: 'h1', value: 'Bearer secret' }],
      auth: { bearer: { token: 'inline-token' } },
    });
  });
});
