import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '../../useCollectionStore';
import { type FileCollectionInfo, useFileCollectionStore } from '../../useFileCollectionStore';
import { fileCollectionName, saveUnsavedAt } from '../fileCollectionSave';

const info = (patch: Partial<FileCollectionInfo> = {}): FileCollectionInfo => ({
  collectionId: 'c',
  directoryPath: '/repo/api',
  lastSynced: 1,
  syncState: 'modified',
  hasUnsavedChanges: true,
  isWatching: true,
  ...patch,
});

describe('saveUnsavedAt', () => {
  beforeEach(() => {
    useCollectionStore.setState({ collections: [{ id: 'c', name: '', items: [] } as never] });
    useFileCollectionStore.setState({ fileCollections: { c: info() }, conflicts: [] });
  });

  it.each([null, '/repo/other'])('has nothing to save at %s', async (path) => {
    expect(await saveUnsavedAt(path)).toBeNull();
  });

  it.each([
    ['disk full', new Error('disk full')],
    ['refused', 'refused'],
  ])('returns "%s" instead of rejecting', async (message, thrown) => {
    const { syncFileCollection } = await import('../../useFileCollectionStore');
    vi.mocked(syncFileCollection).mockRejectedValueOnce(thrown);
    expect(await saveUnsavedAt('/repo/api')).toBe(message);
  });

  it('names an unnamed collection after its folder', () => {
    expect(fileCollectionName(info())).toBe('api');
    expect(fileCollectionName(info({ directoryPath: '/' }))).toBe('/');
  });
});

vi.mock('../../useFileCollectionStore', async (original) => ({
  ...(await original<typeof import('../../useFileCollectionStore')>()),
  syncFileCollection: vi.fn(),
}));
