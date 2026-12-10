import { SyncChannelInUseError } from '@shared/sync/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '../useCollectionStore';
import { exportCollectionToFiles, useFileCollectionStore } from '../useFileCollectionStore';
import { useSyncStore } from '../useSyncStore';

const saveToDirectory = vi.fn(async () => ({ success: true }));
const list = vi.fn();

beforeEach(() => {
  const store = useCollectionStore.getState();
  const collection = store.createNewCollection('Bound');
  store.addCollection({ ...collection, id: 'bound-1' });
  (window as unknown as { electron: unknown }).electron = {
    collections: { saveToDirectory, watchDirectory: vi.fn(async () => ({ success: true })) },
    s3Sync: { list },
  };
});

afterEach(() => {
  delete (window as { electron?: unknown }).electron;
  useCollectionStore.getState().removeCollection('bound-1');
  useSyncStore.setState({ bindings: {} });
  saveToDirectory.mockClear();
  list.mockReset();
});

describe('exportCollectionToFiles on a bucket-bound collection (ADR 0047 invariant 5)', () => {
  it('refuses when main reports a binding, even with sync off / store not hydrated', async () => {
    list.mockResolvedValue({ ok: true, result: [{ collectionId: 'bound-1' }] });
    expect(useSyncStore.getState().bindings['bound-1']).toBeUndefined();
    await expect(exportCollectionToFiles('bound-1', '/tmp/out')).rejects.toBeInstanceOf(
      SyncChannelInUseError
    );
    expect(saveToDirectory).not.toHaveBeenCalled();
    expect(useFileCollectionStore.getState().fileCollections['bound-1']).toBeUndefined();
  });

  it('refuses when binding state cannot be read (fails closed)', async () => {
    list.mockResolvedValue({ ok: false, error: 'main unavailable' });
    await expect(exportCollectionToFiles('bound-1', '/tmp/out')).rejects.toThrow();
    expect(saveToDirectory).not.toHaveBeenCalled();
  });

  it('still exports an unbound collection', async () => {
    list.mockResolvedValue({ ok: true, result: [] });
    await exportCollectionToFiles('bound-1', '/tmp/out');
    expect(saveToDirectory).toHaveBeenCalledTimes(1);
  });
});
