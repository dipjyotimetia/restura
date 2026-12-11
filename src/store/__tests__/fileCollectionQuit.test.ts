import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  discardUnsavedFileCollections,
  listUnsavedFileCollections,
  saveUnsavedFileCollections,
  whenFileCollectionSavesSettled,
} from '../lib/fileCollectionQuit';
import { useCollectionStore } from '../useCollectionStore';
import { type FileCollectionInfo, useFileCollectionStore } from '../useFileCollectionStore';

function info(id: string, patch: Partial<FileCollectionInfo> = {}): FileCollectionInfo {
  return {
    collectionId: id,
    directoryPath: `/repo/${id}`,
    lastSynced: 1,
    syncState: 'synced',
    isWatching: true,
    ...patch,
  };
}

describe('quit handshake helpers for folder-backed collections', () => {
  beforeEach(() => {
    delete (window as unknown as { electron?: unknown }).electron;
    useCollectionStore.setState({
      collections: [
        { id: 'edited', name: 'Edited API', items: [] } as never,
        { id: 'clean', name: 'Clean API', items: [] } as never,
      ],
    });
    useFileCollectionStore.setState({
      fileCollections: {
        edited: info('edited', { syncState: 'modified', hasUnsavedChanges: true }),
        clean: info('clean'),
        conflicted: info('conflicted', { syncState: 'conflict' }),
      },
      conflicts: [
        {
          collectionId: 'conflicted',
          itemName: 'conflicted',
          filePath: '/repo/conflicted',
          localModified: 1,
          externalModified: 2,
        },
      ],
    });
  });

  it('lists only collections whose in-app copy is not on disk', () => {
    expect(listUnsavedFileCollections()).toEqual([
      { collectionId: 'edited', name: 'Edited API', directoryPath: '/repo/edited' },
      // No collection loaded: falls back to the folder name.
      { collectionId: 'conflicted', name: 'conflicted', directoryPath: '/repo/conflicted' },
    ]);
  });

  it('saves through the normal save path and never saves over a conflict', async () => {
    const saveToDirectory = vi.fn().mockResolvedValue({ success: true });
    (window as unknown as { electron: unknown }).electron = {
      collections: { saveToDirectory },
    };

    const failures = await saveUnsavedFileCollections();

    expect(saveToDirectory).toHaveBeenCalledTimes(1);
    expect(saveToDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'edited' }),
      '/repo/edited'
    );
    expect(failures).toEqual([
      expect.objectContaining({ collectionId: 'conflicted', name: 'conflicted' }),
    ]);
    expect(useFileCollectionStore.getState().fileCollections.edited?.syncState).toBe('synced');
  });

  it('reports a failed save', async () => {
    const saveToDirectory = vi.fn().mockResolvedValue({ success: false, error: 'disk full' });
    (window as unknown as { electron: unknown }).electron = {
      collections: { saveToDirectory },
    };
    useFileCollectionStore.setState((state) => ({
      fileCollections: { edited: state.fileCollections.edited as FileCollectionInfo },
    }));

    expect(await saveUnsavedFileCollections()).toEqual([
      { collectionId: 'edited', name: 'Edited API', error: 'disk full' },
    ]);
  });

  it('discard marks every unsaved collection clean and drops its conflicts', () => {
    discardUnsavedFileCollections();

    const state = useFileCollectionStore.getState();
    expect(listUnsavedFileCollections()).toEqual([]);
    expect(state.fileCollections.edited).toMatchObject({ syncState: 'synced' });
    expect(state.fileCollections.edited?.hasUnsavedChanges).toBeUndefined();
    expect(state.conflicts).toEqual([]);
  });

  it('waits for a running save to finish before reporting', async () => {
    useFileCollectionStore.getState().updateSyncState('edited', 'loading');
    let settled = false;
    const waiting = whenFileCollectionSavesSettled(5_000).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    useFileCollectionStore.getState().markAsSynced('edited');
    await waiting;
    expect(settled).toBe(true);
  });

  it('stops waiting after the timeout', async () => {
    vi.useFakeTimers();
    try {
      useFileCollectionStore.getState().updateSyncState('edited', 'loading');
      const waiting = whenFileCollectionSavesSettled(100);
      await vi.advanceTimersByTimeAsync(100);
      await expect(waiting).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
