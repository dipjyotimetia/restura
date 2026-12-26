import type { GitMergeState } from '@shared/git-types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

import { GitSyncBar } from '../GitSyncBar';

const idle: GitMergeState = { phase: 'idle', branch: 'main', dirty: true };

function setup(overrides: Partial<Parameters<typeof GitSyncBar>[0]> = {}) {
  const props = {
    mergeState: idle,
    busy: false,
    mergeMessage: '',
    onBusyChange: vi.fn(),
    sync: vi.fn(),
    setRemote: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
  render(<GitSyncBar {...props} />);
  return props;
}

describe('GitSyncBar', () => {
  beforeEach(() => {
    toastMock.error.mockReset();
    toastMock.success.mockReset();
  });

  it('says in view what Sync does', () => {
    setup();
    expect(
      screen.getByText('Commits this collection, then pulls and pushes the branch.')
    ).toBeInTheDocument();
  });

  it('syncs with the optional note and reports what happened', async () => {
    const props = setup({
      sync: vi.fn().mockResolvedValue({
        ok: true,
        result: {
          status: 'synced',
          branch: 'main',
          remote: 'origin',
          committed: { sha: 'a'.repeat(40), abbreviatedSha: 'aaaaaaa', changes: 2 },
          pulled: 'merged',
          pushed: true,
          publishedUpstream: false,
        },
      }),
    });
    fireEvent.change(screen.getByLabelText('Sync note'), { target: { value: 'tweak' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(props.sync).toHaveBeenCalledWith({ message: 'tweak' });
    expect(toastMock.success.mock.calls[0]?.[0]).toMatchInlineSnapshot(
      `"Synced main: committed 2 changes, merged remote changes, pushed to origin"`
    );
  });

  it('offers to add a remote when none is configured, then syncs again', async () => {
    const sync = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, result: { status: 'no-remote', branch: 'main' } })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          status: 'synced',
          branch: 'main',
          remote: 'origin',
          committed: null,
          pulled: 'none',
          pushed: true,
          publishedUpstream: true,
        },
      });
    const props = setup({ sync });
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    const input = await screen.findByLabelText('Remote URL');
    fireEvent.change(input, { target: { value: 'git@example.com:acme/r.git' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add remote and sync' }));
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
    expect(props.setRemote).toHaveBeenCalledWith('git@example.com:acme/r.git');
    expect(toastMock.success).toHaveBeenCalledWith('Synced main: published the branch to origin');
  });

  it('pauses on conflicts and continues once the merge is resolved', async () => {
    const sync = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        status: 'conflicts',
        branch: 'main',
        remote: 'origin',
        committed: null,
        state: {
          phase: 'conflicted',
          branch: 'main',
          mergeHead: 'b'.repeat(40),
          suggestedMessage: 'Merge origin/main',
          conflicts: [{}, {}],
        },
      },
    });
    setup({ sync });
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(toastMock.error.mock.calls[0]?.[0]).toMatchInlineSnapshot(
      `"Sync paused: resolve 2 conflicts below, then choose Continue sync."`
    );
  });

  it('labels the button Continue sync for a resolved merge and passes the merge message', async () => {
    const sync = vi.fn().mockResolvedValue({ ok: false, error: 'boom', code: 'remote-error' });
    setup({
      sync,
      mergeMessage: 'Merge origin/main with fixes',
      mergeState: {
        phase: 'ready-to-commit',
        branch: 'main',
        mergeHead: 'b'.repeat(40),
        suggestedMessage: 'Merge origin/main',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue sync' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Sync failed: boom'));
    expect(sync).toHaveBeenCalledWith({ mergeMessage: 'Merge origin/main with fixes' });
  });

  it('is disabled while conflicts remain', () => {
    setup({
      mergeState: {
        phase: 'conflicted',
        branch: 'main',
        mergeHead: 'b'.repeat(40),
        suggestedMessage: 'Merge',
        conflicts: [],
      },
    });
    expect(screen.getByRole('button', { name: 'Sync' })).toBeDisabled();
  });
});
