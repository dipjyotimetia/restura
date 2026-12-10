import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  keepLocal: vi.fn(),
  toastError: vi.fn(),
  resolver: null as null | Record<string, unknown>,
}));

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));
vi.mock('@/components/shared/GitMergeResolver', () => ({
  GitMergeResolver: (props: Record<string, unknown>) => {
    mocks.resolver = props;
    return <div data-testid="resolver">{props.busy ? 'busy' : 'idle'}</div>;
  },
}));
vi.mock('@/store/useFileCollectionStore', () => ({
  keepLocalVersion: mocks.keepLocal,
  loadCollectionFromDirectory: vi.fn(),
  resolveFolderSyncConflict: mocks.resolve,
  useFileCollectionStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ removeConflict: vi.fn(), getFileInfo: vi.fn() }),
}));

import { ConflictDialog } from '../ConflictDialog';

const detail = (id: string, path: string, relatedPaths: string[] = []) =>
  ({ id, path, relatedPaths }) as never;

function conflictWith(syncConflicts: unknown[]) {
  return {
    collectionId: 'col',
    itemName: 'Team',
    filePath: '/tmp/col',
    localModified: 1,
    externalModified: 2,
    message: 'Your cloud drive made conflict copies',
    syncConflicts,
  } as never;
}

beforeEach(() => {
  mocks.resolve.mockReset();
  mocks.keepLocal.mockReset();
  mocks.toastError.mockReset();
  mocks.resolver = null;
});

describe('ConflictDialog synced-folder conflicts', () => {
  it('lists each copy against its original, falling back to the path itself', () => {
    render(
      <ConflictDialog
        conflict={conflictWith([
          detail('a', 'users (conflict).yml', ['users.yml']),
          detail('b', 'orphan (conflict).yml'),
        ])}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('Synced folder conflict')).toBeInTheDocument();
    expect(screen.getByText('Your cloud drive made conflict copies')).toBeInTheDocument();
    expect(screen.getByText('users.yml → users (conflict).yml')).toBeInTheDocument();
    expect(screen.getByText('orphan (conflict).yml → orphan (conflict).yml')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep both users.yml' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Keep both orphan (conflict).yml' })).toBeEnabled();
  });

  it('Keep both closes once the last conflict is gone', async () => {
    mocks.resolve.mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <ConflictDialog
        conflict={conflictWith([detail('a', 'x (conflict).yml', ['x.yml'])])}
        onClose={onClose}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep both x.yml' }));
    expect(mocks.resolve).toHaveBeenCalledWith('col', { conflictId: 'a', kind: 'keep-both' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('Keep both stays open while other conflicts remain, and toasts an error', async () => {
    const onClose = vi.fn();
    render(
      <ConflictDialog
        conflict={conflictWith([
          detail('a', 'x (conflict).yml', ['x.yml']),
          detail('b', 'y (conflict).yml', ['y.yml']),
        ])}
        onClose={onClose}
      />
    );
    mocks.resolve.mockResolvedValueOnce(undefined);
    await userEvent.click(screen.getByRole('button', { name: 'Keep both x.yml' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Keep both x.yml' })).toBeEnabled()
    );
    expect(onClose).not.toHaveBeenCalled();

    mocks.resolve.mockResolvedValueOnce('Disk is read-only');
    await userEvent.click(screen.getByRole('button', { name: 'Keep both y.yml' }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Disk is read-only'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('wires the merge resolver to the folder conflicts', async () => {
    const onClose = vi.fn();
    const conflicts = [detail('a', 'x (conflict).yml', ['x.yml'])];
    render(<ConflictDialog conflict={conflictWith(conflicts)} onClose={onClose} />);
    const props = mocks.resolver as {
      state: { conflicts: unknown[] };
      getConflict: (id: string) => Promise<unknown>;
      resolveConflict: (resolution: unknown) => Promise<string | undefined>;
      onBusyChange: (busy: boolean) => void;
    };
    expect(props.state.conflicts).toEqual(conflicts);
    await expect(props.getConflict('a')).resolves.toEqual(conflicts[0]);
    await expect(props.getConflict('zzz')).resolves.toBe('Conflict no longer exists');

    mocks.resolve.mockResolvedValueOnce('merge failed');
    await expect(props.resolveConflict({ conflictId: 'a', kind: 'ours' })).resolves.toBe(
      'merge failed'
    );
    expect(onClose).not.toHaveBeenCalled();
    mocks.resolve.mockResolvedValueOnce(undefined);
    await expect(props.resolveConflict({ conflictId: 'a', kind: 'ours' })).resolves.toBeUndefined();
    expect(mocks.resolve).toHaveBeenLastCalledWith('col', { conflictId: 'a', kind: 'ours' });
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => props.onBusyChange(true));
    expect(screen.getByTestId('resolver')).toHaveTextContent('busy');
    expect(screen.getByRole('button', { name: 'Keep both x.yml' })).toBeDisabled();
  });

  it('keeps the dialog open when the resolver leaves other conflicts', async () => {
    const onClose = vi.fn();
    render(
      <ConflictDialog
        conflict={conflictWith([detail('a', 'a.yml'), detail('b', 'b.yml')])}
        onClose={onClose}
      />
    );
    mocks.resolve.mockResolvedValueOnce(undefined);
    const props = mocks.resolver as { resolveConflict: (r: unknown) => Promise<unknown> };
    await props.resolveConflict({ conflictId: 'a', kind: 'theirs' });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('ConflictDialog keep local errors', () => {
  it('toasts a thrown error message, or a fallback for non-errors', async () => {
    const plain = {
      collectionId: 'col',
      itemName: 'Item',
      filePath: '/tmp/col/item.yml',
      localModified: 1,
      externalModified: 2,
    } as never;
    const onClose = vi.fn();
    render(<ConflictDialog conflict={plain} onClose={onClose} />);
    const keep = screen.getByRole('button', { name: /Keep (my|local)/i });
    mocks.keepLocal.mockRejectedValueOnce(new Error('EACCES'));
    await userEvent.click(keep);
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('EACCES'));
    mocks.keepLocal.mockRejectedValueOnce('weird');
    await userEvent.click(keep);
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenLastCalledWith('Failed to resolve the conflict')
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});
