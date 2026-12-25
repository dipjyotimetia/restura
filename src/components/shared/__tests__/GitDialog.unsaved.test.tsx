import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const saveMock = vi.hoisted(() => vi.fn());
const useGitMock = vi.hoisted(() => vi.fn());

vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => true,
}));
vi.mock('@/lib/shared/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/feature-flags')>()),
  useFlag: () => true,
}));
vi.mock('@/hooks/useGit', () => ({ useGit: useGitMock }));
vi.mock('@/store/useFileCollectionStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/store/useFileCollectionStore')>()),
  syncFileCollection: saveMock,
}));

import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { GitDialog } from '../GitDialog';

/** Git only sees the folder: edits that are still only in the app must not be lost on it. */
describe('GitDialog with edits that are not in the folder', () => {
  const upToDate = {
    ok: true,
    result: {
      status: 'synced',
      branch: 'main',
      remote: 'origin',
      committed: null,
      pulled: 'none',
      pushed: false,
      publishedUpstream: false,
    },
  };
  const git = {
    status: { branch: 'main', ahead: 0, behind: 0, clean: true, files: [] },
    branches: [],
    log: [],
    loading: false,
    error: null,
    notARepo: false,
    mergeState: { phase: 'idle', branch: 'main', dirty: false } as Record<string, unknown>,
    refresh: vi.fn(),
    sync: vi.fn(),
  };
  const open = () =>
    render(<GitDialog collectionName="Users" directoryPath="/tmp/users" open onClose={vi.fn()} />);
  const state = (syncState: 'synced' | 'modified' | 'conflict') => {
    useFileCollectionStore.getState().updateSyncState('c1', syncState);
  };

  beforeEach(() => {
    toastMock.error.mockReset();
    toastMock.success.mockReset();
    useGitMock.mockReset().mockImplementation(() => git);
    git.mergeState = { phase: 'idle', branch: 'main', dirty: false };
    git.refresh.mockReset();
    git.sync.mockReset().mockResolvedValue(upToDate);
    saveMock.mockReset().mockImplementation(async () => {
      state('synced');
      return { success: true };
    });
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    useFileCollectionStore.getState().registerFileCollection('c1', '/tmp/users');
  });

  it('Sync saves the collection to its folder first', async () => {
    state('modified');
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() => expect(git.sync).toHaveBeenCalledTimes(1));
    expect(saveMock).toHaveBeenCalledWith('c1');
    expect(saveMock.mock.invocationCallOrder[0]).toBeLessThan(
      git.sync.mock.invocationCallOrder[0]!
    );
  });

  it('Sync stops, with the reason, when the save fails', async () => {
    state('modified');
    saveMock.mockResolvedValue({ success: false, error: 'EACCES: read-only folder' });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Sync failed: EACCES: read-only folder')
    );
    expect(git.sync).not.toHaveBeenCalled();
  });

  it('Sync does not save over files that changed on disk', async () => {
    state('conflict');
    open();
    expect(screen.getByText(/Resolve that conflict first/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save to disk' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(expect.stringMatching(/resolve the conflict/))
    );
    expect(saveMock).not.toHaveBeenCalled();
    expect(git.sync).not.toHaveBeenCalled();
  });

  it('leads back to a conflict whose dialog was closed', () => {
    const question = {
      collectionId: 'c1',
      itemName: 'health.yaml',
      filePath: '/tmp/users/health.yaml',
      localModified: 1,
      externalModified: 2,
      hidden: true,
    };
    useFileCollectionStore.getState().addConflict(question);
    state('conflict');
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Resolve…' }));
    expect(useFileCollectionStore.getState().conflicts).toEqual([{ ...question, hidden: false }]);
  });

  it('Continue sync never saves over a resolved merge', async () => {
    state('modified');
    git.mergeState = {
      phase: 'ready-to-commit',
      branch: 'main',
      suggestedMessage: 'Merge origin/main',
      conflicts: [],
    };
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Continue sync' }));
    await waitFor(() => expect(git.sync).toHaveBeenCalledTimes(1));
    expect(saveMock).not.toHaveBeenCalled();
  });

  it('Changes says what is missing and offers to save it, then refreshes', async () => {
    state('modified');
    open();
    expect(screen.getByText(/not saved to its folder yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save to disk' }));
    await waitFor(() => expect(git.refresh).toHaveBeenCalled());
    expect(screen.queryByText(/not saved to its folder yet/)).toBeNull();
  });

  it('says nothing when the folder is up to date', () => {
    open();
    expect(screen.queryByText(/not saved to its folder yet/)).toBeNull();
  });
});
