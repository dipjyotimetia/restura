import type { GitMergeConflictDetail } from '@shared/git-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI } from '../../../electron/types/electron-api';
import { useCollectionStore } from '../useCollectionStore';
import {
  cleanupFileCollectionWatcher,
  initFileCollectionWatcher,
  resolveFolderSyncConflict,
  restoreFileCollectionWatchers,
  useFileCollectionStore,
} from '../useFileCollectionStore';
import { useSettingsStore } from '../useSettingsStore';

type Collections = ElectronAPI['collections'];
const DIR = '/drive/shop';
const copy = { id: 'copy-1', path: 'health.yaml', relatedPaths: [] } as unknown;
const conflicts = [copy as GitMergeConflictDetail];

/** A folder collection with folder sync on, and hands on what main would send. */
function open(overrides: Partial<Record<keyof Collections, unknown>> = {}) {
  let change: Parameters<Collections['onFileChanged']>[0] = () => undefined;
  let copies: Parameters<NonNullable<Collections['onSyncConflicts']>>[0] = () => undefined;
  const api = {
    watchDirectory: vi.fn(async () => ({ success: true })),
    loadFromDirectory: vi.fn(async () => ({
      success: true,
      collection: { id: 'x', name: 'From disk', items: [] },
    })),
    onFileChanged: (callback: typeof change) => {
      change = callback;
      return () => undefined;
    },
    onSyncConflicts: (callback: typeof copies) => {
      copies = callback;
      return () => undefined;
    },
    resolveSyncConflict: vi.fn(async () => ({ success: true, remaining: 0 })),
    ...overrides,
  };
  (window as unknown as { electron?: unknown }).electron = { collections: api };
  useCollectionStore.setState({ collections: [{ id: 'c', name: 'Shop', items: [] }] });
  useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
  useFileCollectionStore.getState().registerFileCollection('c', DIR);
  initFileCollectionWatcher();
  const file = { type: 'modified' as const, filePath: `${DIR}/health.yaml`, directoryPath: DIR };
  return {
    api,
    fileChanged: () => change(file),
    copiesFound: (found: GitMergeConflictDetail[]) =>
      copies({ directoryPath: DIR, conflicts: found }),
  };
}

const info = () => useFileCollectionStore.getState().fileCollections.c;
const openConflicts = () => useFileCollectionStore.getState().conflicts;
const name = () => useCollectionStore.getState().getCollectionById('c')?.name;
const edit = () => useCollectionStore.getState().updateCollection('c', { name: 'Mine' });
const takeIncoming = () =>
  resolveFolderSyncConflict('c', { conflictId: 'copy-1', kind: 'choice', choice: 'incoming' });

describe('a cloud-drive copy next to a folder collection', () => {
  beforeEach(() => {
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { enabled: true } },
    }));
  });
  afterEach(() => {
    cleanupFileCollectionWatcher();
    delete (window as unknown as { electron?: unknown }).electron;
  });

  it('asks once: the original changing too is no conflict with edits nobody made', async () => {
    const { copiesFound, fileChanged, api } = open();
    copiesFound(conflicts);
    fileChanged();
    expect(openConflicts()).toHaveLength(1);
    await expect(takeIncoming()).resolves.toBeNull();
    expect(openConflicts()).toEqual([]);
    expect(api.loadFromDirectory).toHaveBeenCalledOnce();
    expect([info()?.syncState, name()]).toEqual(['synced', 'From disk']);
  });

  it('loads the folder when the other person resolves the copy', async () => {
    const { copiesFound, fileChanged } = open();
    copiesFound(conflicts);
    fileChanged();
    copiesFound([]);
    await vi.waitFor(() => expect(name()).toBe('From disk'));
    expect([info()?.syncState, openConflicts().length]).toEqual(['synced', 0]);
  });

  it.each([
    ['before', () => edit()],
    ['after', () => undefined],
  ])('never reloads over an edit made %s the copy was found', async (when, first) => {
    const { copiesFound, api } = open({
      mergeExternal: vi.fn(async () => ({ success: true, status: 'unchanged' })),
    });
    first();
    copiesFound(conflicts);
    if (when === 'after') edit();
    await expect(takeIncoming()).resolves.toBeNull();
    expect(api.loadFromDirectory).not.toHaveBeenCalled();
    expect([info()?.syncState, name()]).toEqual(['modified', 'Mine']);
  });

  it('still asks about a change on disk when there are edits', () => {
    const { copiesFound, fileChanged } = open();
    copiesFound(conflicts);
    edit();
    fileChanged();
    expect(openConflicts()).toHaveLength(2);
  });
});

describe('a start with a root file that cannot be read', () => {
  afterEach(() => {
    delete (window as unknown as { electron?: unknown }).electron;
  });

  it('registers the folder all the same, so Git can finish the merge that broke it', async () => {
    const { api } = open({
      loadFromDirectory: vi.fn(async () => ({
        success: false,
        error: 'Could not read opencollection.yml',
        unreadableFiles: [{ path: 'opencollection.yml', kind: 'yaml', reason: 'markers' }],
      })),
    });
    await restoreFileCollectionWatchers();
    expect(api.watchDirectory).toHaveBeenCalledExactlyOnceWith(DIR);
    expect(info()).toMatchObject({ syncState: 'error', isWatching: true });
    expect(name()).toBe('Shop');
  });
});
