import type { GitMergeState } from '@shared/git-types';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const electronApiMock = vi.hoisted(() => ({ current: null as unknown }));
const useGitMock = vi.hoisted(() => vi.fn());
const platformMock = vi.hoisted(() => ({ electron: false, syncFlag: true }));

vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  getElectronAPI: () => electronApiMock.current,
  isElectron: () => platformMock.electron,
}));
vi.mock('@/lib/shared/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/feature-flags')>()),
  useFlag: () => platformMock.syncFlag,
}));

const git = {
  status: {
    branch: 'feature/collection' as string | null,
    ahead: 2,
    behind: 1,
    clean: false,
    files: [
      { path: 'staged.yml', staged: 'M', unstaged: '.' },
      { path: 'working.yml', staged: '.', unstaged: 'M' },
    ],
  },
  branches: [
    {
      name: 'feature/collection',
      isCurrent: true,
      isRemote: false,
      upstream: 'origin/feature/collection',
    },
  ],
  log: [],
  loading: false,
  error: null as string | null,
  notARepo: false,
  mergeState: {
    phase: 'idle' as const,
    branch: 'feature/collection',
    dirty: false,
  } as GitMergeState,
  refresh: vi.fn(),
  init: vi.fn(),
  stage: vi.fn().mockResolvedValue(null),
  unstage: vi.fn().mockResolvedValue(null),
  discard: vi.fn().mockResolvedValue(null),
  diff: vi.fn().mockResolvedValue('diff --git a/working.yml b/working.yml'),
  commit: vi.fn().mockResolvedValue(null),
  createBranch: vi.fn(),
  checkout: vi.fn(),
  fetch: vi.fn().mockResolvedValue(null),
  pull: vi.fn().mockResolvedValue(null),
  push: vi.fn().mockResolvedValue(null),
  startMerge: vi.fn().mockResolvedValue(null),
  getMergeConflict: vi.fn(),
  resolveMergeConflict: vi.fn().mockResolvedValue(null),
  abortMerge: vi.fn().mockResolvedValue(null),
  completeMerge: vi.fn().mockResolvedValue(null),
  sync: vi.fn(),
  setRemote: vi.fn().mockResolvedValue(null),
};

vi.mock('@/hooks/useGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useGit')>()),
  useGit: useGitMock,
}));

import { GitDialog } from '../GitDialog';

describe('GitDialog', () => {
  beforeEach(() => {
    electronApiMock.current = null;
    platformMock.electron = false;
    platformMock.syncFlag = true;
    useGitMock.mockReset().mockImplementation(() => git);
    toastMock.error.mockReset();
    toastMock.success.mockReset();
    Object.assign(git, {
      status: {
        branch: 'feature/collection',
        ahead: 2,
        behind: 1,
        clean: false,
        files: [
          { path: 'staged.yml', staged: 'M', unstaged: '.' },
          { path: 'working.yml', staged: '.', unstaged: 'M' },
        ],
      },
      branches: [
        {
          name: 'feature/collection',
          isCurrent: true,
          isRemote: false,
          upstream: 'origin/feature/collection',
          oid: 'a'.repeat(40),
        },
        { name: 'main', isCurrent: false, isRemote: false, oid: 'b'.repeat(40) },
      ],
      log: [
        {
          sha: 'a'.repeat(40),
          abbreviatedSha: 'aaaaaaa',
          author: 'A',
          email: 'a@x',
          timestamp: 0,
          subject: 'Initial',
        },
      ],
      loading: false,
      error: null,
      notARepo: false,
      mergeState: {
        phase: 'idle',
        branch: 'feature/collection',
        dirty: false,
      },
    });
    for (const fn of [
      git.refresh,
      git.init,
      git.stage,
      git.unstage,
      git.discard,
      git.diff,
      git.commit,
      git.createBranch,
      git.checkout,
      git.fetch,
      git.pull,
      git.push,
      git.startMerge,
      git.resolveMergeConflict,
      git.abortMerge,
      git.completeMerge,
    ])
      fn.mockReset().mockResolvedValue(null);
    git.getMergeConflict.mockReset();
  });

  it('stages every file at once, and closes a diff that it made stale', async () => {
    git.status.files.push({ path: 'new.yml', staged: '?', unstaged: '?' });
    git.diff.mockResolvedValue('');
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'new.yml' }));
    expect(await screen.findByText('File diff: new.yml')).toBeInTheDocument();
    expect(screen.getByText(/new to Git, so there is nothing to compare/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Stage all' }));
    await waitFor(() => expect(git.stage).toHaveBeenCalledWith(['working.yml', 'new.yml']));
    expect(screen.queryByText(/^File diff/)).toBeNull();
  });

  it('shows one-click Sync only on desktop with the kill switch on', () => {
    const { unmount } = render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    expect(screen.queryByRole('button', { name: 'Sync' })).toBeNull();
    unmount();

    platformMock.electron = true;
    platformMock.syncFlag = false;
    const second = render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    expect(screen.queryByRole('button', { name: 'Sync' })).toBeNull();
    second.unmount();

    platformMock.syncFlag = true;
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    expect(screen.getByRole('button', { name: 'Sync' })).toBeEnabled();
  });

  it('separates index and working-tree changes and exposes guarded sync controls', async () => {
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );

    expect(screen.getByText('origin/feature/collection')).toBeInTheDocument();
    expect(screen.getByText('2 to push, 1 to pull')).toBeInTheDocument();
    expect(screen.getByText('Staged')).toBeInTheDocument();
    expect(screen.getByText('Unstaged')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pull' })).toBeDisabled();
    expect(screen.getByText('Commit 1 staged file')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Stage' }));
    expect(git.stage).toHaveBeenCalledWith(['working.yml']);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fetch' })).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: 'Discard' })[1]!);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Discard your changes to working.yml?'
    );
  });

  it('shows no facts before Git answers, nor after it failed', () => {
    Object.assign(git, { status: null, mergeState: null });
    const { rerender } = render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    expect(screen.getByText('Reading the repository…')).toBeInTheDocument();
    for (const text of ['Detached HEAD', 'No upstream', 'Working tree clean']) {
      expect(screen.queryByText(text)).toBeNull();
    }
    expect(screen.queryByRole('button', { name: 'Push' })).toBeNull();
    git.error = 'Directory not allowed';
    rerender(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    expect(screen.getByText('Directory not allowed')).toBeInTheDocument();
    expect(screen.queryByText('Reading the repository…')).toBeNull();
    expect(screen.queryByText('Working tree clean')).toBeNull();
  });

  it('offers no way to drop the other side during a merge', () => {
    git.mergeState = {
      phase: 'ready-to-commit',
      branch: 'main',
      mergeHead: 'c'.repeat(40),
      suggestedMessage: 'Merge',
    };
    git.status.files.push({ path: 'open.yml', staged: 'U', unstaged: 'U' });
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    expect(screen.queryByRole('button', { name: 'Unstage' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(screen.getByText(/cannot be unstaged or discarded during a merge/)).toBeVisible();
    // An open conflict is not staged, whatever Git's two-letter code looks like.
    expect(screen.getByText('Commit 1 staged file')).toBeInTheDocument();
  });

  it('initialises an untracked workspace and presents errors', async () => {
    git.notARepo = true;
    git.error = 'Git is only available in the desktop app';
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    expect(screen.getByText('Initialize Git repository')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Initialize Git repository'));
    await waitFor(() => expect(git.init).toHaveBeenCalled());
  });

  it('commits the index, changes branches, shows a diff, and syncs', async () => {
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), {
      target: { value: 'Commit index' },
    });
    fireEvent.click(screen.getByText('Commit 1 staged file'));
    await waitFor(() => expect(git.commit).toHaveBeenCalledWith('Commit index'));
    fireEvent.click(screen.getByText('Unstage'));
    await waitFor(() => expect(git.unstage).toHaveBeenCalledWith(['staged.yml']));
    fireEvent.click(screen.getByText('working.yml'));
    await waitFor(() => expect(git.diff).toHaveBeenCalledWith('working.yml', false));
    fireEvent.click(screen.getByRole('button', { name: 'Fetch' }));
    await waitFor(() => expect(git.fetch).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Push' }));
    await waitFor(() => expect(git.push).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'main' }));
    await waitFor(() => expect(git.checkout).toHaveBeenCalledWith('main'));
    fireEvent.change(screen.getByRole('textbox', { name: 'New branch name' }), {
      target: { value: 'new-branch' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create branch' }));
    await waitFor(() => expect(git.createBranch).toHaveBeenCalledWith('new-branch'));
  });

  it('renders a clean detached workspace and permits a pull', async () => {
    git.status = { branch: null, ahead: 0, behind: 0, clean: true, files: [] };
    git.branches = [];
    git.log = [];
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    expect(screen.getByText('Working tree clean')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pull' }));
    await waitFor(() => expect(git.pull).toHaveBeenCalled());
  });

  it('reports remote sync failures', async () => {
    git.push.mockResolvedValueOnce('remote rejected the branch');
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Push' }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Push failed: remote rejected the branch')
    );
  });

  it('releases the busy lock when a git call rejects instead of returning an error', async () => {
    git.fetch.mockRejectedValueOnce(new Error('IPC handler missing'));
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fetch' }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Fetch failed: IPC handler missing')
    );
    // The dialog is usable again rather than locked behind a stuck `busy`.
    expect(screen.getByRole('button', { name: 'Fetch' })).toBeEnabled();
  });

  it('starts a merge from a pinned non-current branch', async () => {
    git.status = { branch: 'feature/collection', ahead: 0, behind: 0, clean: true, files: [] };
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Merge source' }), {
      target: { value: 'main' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Merge branch' }));

    await waitFor(() => expect(git.startMerge).toHaveBeenCalledWith('main', 'b'.repeat(40)));
    expect(screen.queryByRole('option', { name: 'feature/collection' })).not.toBeInTheDocument();
  });

  it('resumes a structured OpenCollection conflict and submits resolved YAML', async () => {
    const conflict = {
      id: 'conflict-1',
      path: 'requests/get-user.yml',
      relatedPaths: ['requests/get-user.yml'],
      status: 'both-modified' as const,
      kind: 'text' as const,
      openCollectionKind: 'request' as const,
    };
    git.mergeState = {
      phase: 'conflicted',
      branch: 'feature/collection',
      mergeHead: 'c'.repeat(40),
      conflicts: [conflict],
      suggestedMessage: "Merge branch 'main'",
    };
    git.getMergeConflict.mockResolvedValue({
      ...conflict,
      strategy: 'structured',
      base: { present: true, content: 'type: http\nname: User\nurl: /v1\n' },
      local: { present: true, content: 'type: http\nname: User\nurl: /local\n' },
      incoming: { present: true, content: 'type: http\nname: User\nurl: /incoming\n' },
      proposedContent: 'type: http\nname: User\nurl: /local\n',
      structured: {
        result: { type: 'http', name: 'User', url: '/local' },
        conflicts: [
          {
            path: '/url',
            base: { present: true, value: '/v1' },
            local: { present: true, value: '/local' },
            incoming: { present: true, value: '/incoming' },
          },
        ],
      },
    });

    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    expect(screen.getByText('Merge interrupted')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /requests\/get-user.yml/ }));
    expect(await screen.findByText('/url')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use incoming for /url' }));
    fireEvent.click(screen.getByRole('button', { name: 'Resolve file' }));

    await waitFor(() =>
      expect(git.resolveMergeConflict).toHaveBeenCalledWith(
        expect.objectContaining({
          conflictId: 'conflict-1',
          kind: 'content',
          content: expect.stringContaining('/incoming'),
        })
      )
    );
  });

  describe('merge resolver async guards', () => {
    const conflictA = {
      id: 'conflict-a',
      path: 'requests/a.yml',
      relatedPaths: ['requests/a.yml'],
      status: 'both-modified' as const,
      kind: 'text' as const,
      openCollectionKind: 'request' as const,
    };
    const conflictB = {
      ...conflictA,
      id: 'conflict-b',
      path: 'requests/b.yml',
      relatedPaths: ['requests/b.yml'],
    };
    const detailFor = (conflict: typeof conflictA) => ({
      ...conflict,
      strategy: 'structured' as const,
      base: { present: true, content: 'type: http\nname: A\nurl: /v1\n' },
      local: { present: true, content: 'type: http\nname: A\nurl: /local\n' },
      incoming: { present: true, content: 'type: http\nname: A\nurl: /incoming\n' },
      proposedContent: 'type: http\nname: A\nurl: /local\n',
      structured: {
        result: { type: 'http', name: 'A', url: '/local' },
        conflicts: [
          {
            path: `/url-${conflict.id}`,
            base: { present: true, value: '/v1' },
            local: { present: true, value: '/local' },
            incoming: { present: true, value: '/incoming' },
          },
        ],
      },
    });
    beforeEach(() => {
      git.mergeState = {
        phase: 'conflicted',
        branch: 'feature/collection',
        mergeHead: 'c'.repeat(40),
        conflicts: [conflictA, conflictB],
        suggestedMessage: "Merge branch 'main'",
      };
    });

    it('reports a rejected conflict read instead of staying in loading', async () => {
      git.getMergeConflict.mockRejectedValueOnce(new Error('read failed'));
      render(
        <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
      );
      fireEvent.click(screen.getByRole('button', { name: /requests\/a.yml/ }));
      await waitFor(() =>
        expect(toastMock.error).toHaveBeenCalledWith('Unable to read conflict: read failed')
      );
    });

    it('reports a rejected resolve and releases the busy lock', async () => {
      git.getMergeConflict.mockResolvedValueOnce(detailFor(conflictA));
      git.resolveMergeConflict.mockRejectedValueOnce(new Error('write failed'));
      render(
        <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
      );
      fireEvent.click(screen.getByRole('button', { name: /requests\/a.yml/ }));
      await screen.findByText('/url-conflict-a');
      fireEvent.click(screen.getByRole('button', { name: 'Use incoming for /url-conflict-a' }));
      fireEvent.click(screen.getByRole('button', { name: 'Resolve file' }));
      await waitFor(() =>
        expect(toastMock.error).toHaveBeenCalledWith('Resolve failed: write failed')
      );
      expect(screen.getByRole('button', { name: 'Resolve file' })).toBeEnabled();
    });
  });

  it('offers choice-only resolution and marks submodules for external handling', async () => {
    const binaryConflict = {
      id: 'binary-1',
      path: 'asset.bin',
      relatedPaths: ['asset.bin'],
      status: 'both-modified' as const,
      kind: 'binary' as const,
    };
    git.mergeState = {
      phase: 'conflicted',
      branch: 'feature/collection',
      mergeHead: 'd'.repeat(40),
      conflicts: [binaryConflict],
      suggestedMessage: 'Merge binary',
    };
    git.getMergeConflict.mockResolvedValue({
      ...binaryConflict,
      strategy: 'choice-only',
      base: { present: true },
      local: { present: true },
      incoming: { present: true },
    });

    const { rerender } = render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: /asset.bin/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use incoming file' }));
    await waitFor(() =>
      expect(git.resolveMergeConflict).toHaveBeenCalledWith({
        conflictId: 'binary-1',
        kind: 'choice',
        choice: 'incoming',
      })
    );

    const submoduleConflict = {
      ...binaryConflict,
      id: 'submodule-1',
      path: 'vendor/module',
      relatedPaths: ['vendor/module'],
      kind: 'submodule' as const,
    };
    git.mergeState = {
      ...git.mergeState,
      conflicts: [submoduleConflict],
    };
    git.getMergeConflict.mockResolvedValue({
      ...submoduleConflict,
      strategy: 'unsupported',
      base: { present: true },
      local: { present: true },
      incoming: { present: true },
    });
    rerender(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: /vendor\/module/ }));
    expect(
      await screen.findByText(/Resolve this submodule with Git outside Restura/)
    ).toBeInTheDocument();
  });

  it('requires confirmation to abort and an explicit message to complete a merge', async () => {
    git.status = { branch: 'feature/collection', ahead: 0, behind: 0, clean: false, files: [] };
    git.mergeState = {
      phase: 'ready-to-commit',
      branch: 'feature/collection',
      mergeHead: 'e'.repeat(40),
      suggestedMessage: "Merge branch 'main'",
    };
    render(
      <GitDialog collectionName="Workspace" directoryPath="/workspace" open onClose={vi.fn()} />
    );

    const commitButton = screen.getByRole('button', { name: 'Commit merge' });
    expect(commitButton).toBeEnabled();
    fireEvent.click(commitButton);
    await waitFor(() => expect(git.completeMerge).toHaveBeenCalledWith("Merge branch 'main'"));

    fireEvent.click(screen.getByRole('button', { name: 'Abort merge' }));
    expect(screen.getByText('Abort this merge?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Abort and discard' }));
    await waitFor(() => expect(git.abortMerge).toHaveBeenCalled());
  });

  it('keeps the reopened directory visible when the closed directory resolves last', async () => {
    const { useGit: useActualGit } =
      await vi.importActual<typeof import('@/hooks/useGit')>('@/hooks/useGit');
    const directoryA = deferred<GitStatusResult>();
    const directoryB = deferred<GitStatusResult>();
    const status = vi.fn((directoryPath: string) =>
      directoryPath === '/workspace-a' ? directoryA.promise : directoryB.promise
    );
    electronApiMock.current = {
      git: {
        status,
        branchList: vi.fn(async (directoryPath: string) => ({
          ok: true as const,
          branches: [
            {
              name: directoryPath === '/workspace-a' ? 'branch-a' : 'branch-b',
              isCurrent: true,
              isRemote: false,
            },
          ],
        })),
        log: vi.fn(async () => ({ ok: true as const, commits: [] })),
        mergeState: vi.fn(async (directoryPath: string) => ({
          ok: true as const,
          state: {
            phase: 'idle' as const,
            branch: directoryPath === '/workspace-a' ? 'branch-a' : 'branch-b',
            dirty: false,
          },
        })),
      },
    };
    useGitMock.mockImplementation(useActualGit);

    const { rerender } = render(
      <GitDialog collectionName="Workspace A" directoryPath="/workspace-a" open onClose={vi.fn()} />
    );
    await waitFor(() => expect(status).toHaveBeenCalledWith('/workspace-a'));

    rerender(
      <GitDialog
        collectionName="Workspace A"
        directoryPath="/workspace-a"
        open={false}
        onClose={vi.fn()}
      />
    );
    rerender(
      <GitDialog collectionName="Workspace B" directoryPath="/workspace-b" open onClose={vi.fn()} />
    );
    await waitFor(() => expect(status).toHaveBeenCalledWith('/workspace-b'));

    await act(async () => {
      directoryB.resolve(statusResult('branch-b'));
      await directoryB.promise;
    });
    expect(await screen.findAllByText('branch-b')).toHaveLength(2);

    await act(async () => {
      directoryA.resolve(statusResult('branch-a'));
      await directoryA.promise;
    });
    expect(screen.getAllByText('branch-b')).toHaveLength(2);
    expect(screen.queryAllByText('branch-a')).toHaveLength(0);
  });
  it('says when the repository has changes outside the collection', () => {
    useGitMock.mockReturnValue({
      ...git,
      status: { ...git.status, files: [], clean: false, outsideChanges: 2 },
    });
    render(<GitDialog collectionName="API" directoryPath="/repo/api" open onClose={vi.fn()} />);
    expect(screen.getByText(/2 changed files elsewhere in this repository/)).toBeInTheDocument();
    expect(screen.getByText('No changes in this collection')).toBeInTheDocument();
    expect(screen.queryByText('Working tree clean')).toBeNull();
    expect(screen.getByRole('button', { name: 'Pull' })).toBeDisabled();
  });
});

type GitStatusResult = {
  ok: true;
  status: {
    branch: string;
    ahead: number;
    behind: number;
    clean: boolean;
    files: [];
  };
};

function statusResult(branch: string): GitStatusResult {
  return {
    ok: true,
    status: { branch, ahead: 0, behind: 0, clean: true, files: [] },
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
