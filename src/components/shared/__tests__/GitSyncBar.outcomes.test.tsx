import type { GitMergeState } from '@shared/git-types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

import { describeSync, GitSyncBar } from '../GitSyncBar';

const idle: GitMergeState = { phase: 'idle', branch: 'main', dirty: true };
const synced = {
  status: 'synced' as const,
  branch: 'main',
  remote: 'origin',
  committed: null,
  pulled: 'none',
  pushed: false,
  publishedUpstream: false,
};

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

async function needRemote() {
  fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
  return screen.findByLabelText('Remote URL');
}

beforeEach(() => {
  toastMock.error.mockReset();
  toastMock.success.mockReset();
});

describe('describeSync', () => {
  it('says up to date when nothing happened', () => {
    expect(describeSync(synced as never)).toBe('main is already up to date with origin');
  });

  it('names single changes, fast-forwards and a first publish', () => {
    expect(
      describeSync({
        ...synced,
        committed: { sha: 'a', abbreviatedSha: 'a', changes: 1 },
        pulled: 'fast-forward',
        pushed: true,
        publishedUpstream: true,
      } as never)
    ).toBe(
      'Synced main: committed 1 change, pulled remote changes, published the branch to origin'
    );
  });
});

describe('GitSyncBar outcomes', () => {
  it('omits a blank note and reports up to date', async () => {
    const props = setup({ sync: vi.fn().mockResolvedValue({ ok: true, result: synced }) });
    fireEvent.change(screen.getByLabelText('Sync note'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith('main is already up to date with origin')
    );
    expect(props.sync).toHaveBeenCalledWith({});
    expect(props.onBusyChange).toHaveBeenNthCalledWith(1, true);
    expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('continues a resolved merge without a blank merge message', async () => {
    const props = setup({
      mergeState: { phase: 'ready-to-commit' } as unknown as GitMergeState,
      mergeMessage: '  ',
      sync: vi.fn().mockResolvedValue({ ok: true, result: synced }),
    });
    expect(screen.queryByLabelText('Sync note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'About Continue sync' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Commits the resolved merge, then pushes.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Continue sync' }));
    await waitFor(() => expect(props.sync).toHaveBeenCalledWith({}));
  });

  it('reports a failed result', async () => {
    setup({ sync: vi.fn().mockResolvedValue({ ok: false, error: 'auth required' }) });
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Sync failed: auth required'));
  });

  it('a cancelled sync is no failure', async () => {
    setup({
      sync: vi.fn().mockResolvedValue({ ok: false, error: 'Cancelled', code: 'cancelled' }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledOnce());
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it.each([
    [new Error('network down'), 'Sync failed: network down'],
    ['raw', 'Sync failed: raw'],
  ])('reports a thrown sync (%s) and frees the bar', async (thrown, message) => {
    const props = setup({ sync: vi.fn().mockRejectedValue(thrown) });
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message));
    expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: 'Sync' })).toBeEnabled();
  });

  it('explains a single conflict and a rejected push', async () => {
    setup({
      sync: vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          result: { status: 'conflicts', state: { conflicts: [{ id: 'a' }] } },
        })
        .mockResolvedValueOnce({
          ok: true,
          result: { status: 'push-rejected', remote: 'origin', behind: 1 },
        })
        .mockResolvedValueOnce({
          ok: true,
          result: { status: 'push-rejected', remote: 'origin', behind: 3 },
        }),
    });
    const button = screen.getByRole('button', { name: 'Sync' });
    fireEvent.click(button);
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        'Sync paused: resolve 1 conflict below, then choose Continue sync.'
      )
    );
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenLastCalledWith(
        'Push rejected: origin has 1 new commit. Sync again to merge them.'
      )
    );
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenLastCalledWith(
        'Push rejected: origin has 3 new commits. Sync again to merge them.'
      )
    );
  });

  it('is disabled when blocked or busy', () => {
    setup({ mergeState: { phase: 'blocked' } as unknown as GitMergeState });
    expect(screen.getByRole('button', { name: 'Sync' })).toBeDisabled();
  });

  it('busy disables the note and the button', () => {
    setup({ busy: true });
    expect(screen.getByLabelText('Sync note')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Sync' })).toBeDisabled();
  });
});

describe('GitSyncBar add remote', () => {
  const noRemote = () =>
    vi.fn().mockResolvedValue({ ok: true, result: { status: 'no-remote', branch: 'main' } });

  it('ignores a blank URL', async () => {
    const props = setup({ sync: noRemote() });
    const input = await needRemote();
    const add = screen.getByRole('button', { name: 'Add remote and sync' });
    fireEvent.change(input, { target: { value: '   ' } });
    expect(add).toBeDisabled();
    fireEvent.click(add);
    expect(props.setRemote).not.toHaveBeenCalled();
  });

  it('reports a refused remote and keeps the form', async () => {
    const props = setup({
      sync: noRemote(),
      setRemote: vi.fn().mockResolvedValue('not a git URL'),
    });
    const input = await needRemote();
    fireEvent.change(input, { target: { value: ' ftp://x ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add remote and sync' }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Add remote failed: not a git URL')
    );
    expect(props.setRemote).toHaveBeenCalledWith('ftp://x');
    expect(props.sync).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Remote URL')).toHaveValue(' ftp://x ');
  });

  it.each([
    [new Error('ipc closed'), 'Add remote failed: ipc closed'],
    [42, 'Add remote failed: 42'],
  ])('reports a thrown setRemote (%s)', async (thrown, message) => {
    const props = setup({ sync: noRemote(), setRemote: vi.fn().mockRejectedValue(thrown) });
    const input = await needRemote();
    fireEvent.change(input, { target: { value: 'git@host:a/b.git' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add remote and sync' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message));
    expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
  });
});
