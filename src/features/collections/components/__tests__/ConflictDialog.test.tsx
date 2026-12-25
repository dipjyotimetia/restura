import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  syncFileCollection: vi.fn(),
  loadCollectionFromDirectory: vi.fn(),
  removeConflict: vi.fn(),
  getFileInfo: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));
vi.mock('@/store/useFileCollectionStore', () => ({
  syncFileCollection: mocks.syncFileCollection,
  // The real keepLocalVersion saves (non-git origin) and removes the conflict on success.
  keepLocalVersion: async (c: { collectionId: string; itemId?: string }) => {
    const result = await mocks.syncFileCollection(c.collectionId);
    if (result.success) mocks.removeConflict(c.collectionId, c.itemId);
    return result;
  },
  loadCollectionFromDirectory: mocks.loadCollectionFromDirectory,
  useFileCollectionStore: (
    selector: (state: { removeConflict: unknown; getFileInfo: unknown }) => unknown
  ) => selector({ removeConflict: mocks.removeConflict, getFileInfo: mocks.getFileInfo }),
}));

import { ConflictDialog } from '../ConflictDialog';

const conflict = {
  collectionId: 'col-1',
  itemId: 'item-1',
  itemName: 'Get users',
  filePath: '/tmp/col/get-users.yml',
  localModified: 1,
  externalModified: 2,
};

describe('ConflictDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getFileInfo.mockReturnValue({ directoryPath: '/tmp/col' });
  });

  it("after git, offers Load git's version and shows the git wording", () => {
    render(
      <ConflictDialog
        conflict={{
          ...conflict,
          origin: 'git',
          unsavedSecrets: true,
          message: 'Git already changed',
        }}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: "Load git's version" })).toBeTruthy();
    expect(screen.getAllByText(/Git already changed/).length).toBeGreaterThan(0);
  });

  it('does not claim that a file changed when only edits were left unsaved', () => {
    const { rerender } = render(<ConflictDialog conflict={conflict} onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'File changed on disk' })).toBeInTheDocument();
    expect(screen.getByText('External version')).toBeInTheDocument();
    rerender(<ConflictDialog conflict={{ ...conflict, unsavedOnly: true }} onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    expect(screen.queryByText('External version')).toBeNull();
  });

  it('keeps the conflict open and toasts when saving the local version fails', async () => {
    mocks.syncFileCollection.mockResolvedValue({ success: false, error: 'disk full' });
    const onClose = vi.fn();
    render(<ConflictDialog conflict={conflict} onClose={onClose} />);

    await userEvent.click(screen.getByRole('button', { name: 'Keep local' }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('disk full'));
    expect(mocks.removeConflict).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the conflict open and toasts when loading the disk version fails', async () => {
    mocks.loadCollectionFromDirectory.mockResolvedValue({ success: false, error: 'bad yaml' });
    const onClose = vi.fn();
    render(<ConflictDialog conflict={conflict} onClose={onClose} />);

    await userEvent.click(screen.getByRole('button', { name: 'Load external' }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('bad yaml'));
    expect(mocks.removeConflict).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('resolves the conflict and closes when saving succeeds', async () => {
    mocks.syncFileCollection.mockResolvedValue({ success: true });
    const onClose = vi.fn();
    render(<ConflictDialog conflict={conflict} onClose={onClose} />);

    await userEvent.click(screen.getByRole('button', { name: 'Keep local' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.removeConflict).toHaveBeenCalledWith('col-1', 'item-1');
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('renders nothing without a conflict', () => {
    const { container } = render(<ConflictDialog conflict={null} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the conflicting file and an optional message', () => {
    render(
      <ConflictDialog conflict={{ ...conflict, message: 'Renamed upstream' }} onClose={vi.fn()} />
    );
    expect(screen.getByText('Get users')).toBeInTheDocument();
    expect(screen.getByText('/tmp/col/get-users.yml')).toBeInTheDocument();
    expect(screen.getByText('Renamed upstream')).toBeInTheDocument();
  });

  it('shows a saving state while keeping the local version', async () => {
    let resolve!: (v: { success: boolean }) => void;
    mocks.syncFileCollection.mockReturnValue(new Promise((r) => (resolve = r)));
    const onClose = vi.fn();
    render(<ConflictDialog conflict={conflict} onClose={onClose} />);

    await userEvent.click(screen.getByRole('button', { name: 'Keep local' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Load external' })).toBeDisabled();

    resolve({ success: true });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.syncFileCollection).toHaveBeenCalledWith('col-1');
  });

  it('uses a fallback toast when saving fails without an error message', async () => {
    mocks.syncFileCollection.mockResolvedValue({ success: false });
    render(<ConflictDialog conflict={conflict} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Keep local' }));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('Failed to save the local version to disk')
    );
    expect(screen.getByRole('button', { name: 'Keep local' })).toBeEnabled();
  });

  it.each([
    [new Error('EACCES'), 'EACCES'],
    ['boom', 'Failed to resolve the conflict'],
  ])('toasts when saving throws (%s)', async (thrown, message) => {
    mocks.syncFileCollection.mockRejectedValue(thrown);
    const onClose = vi.fn();
    render(<ConflictDialog conflict={conflict} onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Keep local' }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(message));
    expect(mocks.removeConflict).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Keep local' })).toBeEnabled();
  });

  it('reloads the collection from disk and resolves the conflict', async () => {
    mocks.loadCollectionFromDirectory.mockResolvedValue({ success: true });
    const onClose = vi.fn();
    render(<ConflictDialog conflict={conflict} onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Load external' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.getFileInfo).toHaveBeenCalledWith('col-1');
    expect(mocks.loadCollectionFromDirectory).toHaveBeenCalledWith('/tmp/col');
    expect(mocks.removeConflict).toHaveBeenCalledWith('col-1', 'item-1');
  });

  it('resolves without reloading when the collection has no file info', async () => {
    mocks.getFileInfo.mockReturnValue(undefined);
    const onClose = vi.fn();
    render(<ConflictDialog conflict={conflict} onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Load external' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.loadCollectionFromDirectory).not.toHaveBeenCalled();
    expect(mocks.removeConflict).toHaveBeenCalledWith('col-1', 'item-1');
  });

  it('uses a fallback toast when loading fails without an error message', async () => {
    mocks.loadCollectionFromDirectory.mockResolvedValue({ success: false });
    render(<ConflictDialog conflict={conflict} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Load external' }));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('Failed to load the version on disk')
    );
  });

  it.each([
    [new Error('ENOENT'), 'ENOENT'],
    [42, 'Failed to resolve the conflict'],
  ])('toasts when loading throws (%s)', async (thrown, message) => {
    mocks.loadCollectionFromDirectory.mockRejectedValue(thrown);
    const onClose = vi.fn();
    render(<ConflictDialog conflict={conflict} onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Load external' }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(message));
    expect(mocks.removeConflict).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes without resolving when dismissed', async () => {
    const onClose = vi.fn();
    render(<ConflictDialog conflict={conflict} onClose={onClose} />);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.removeConflict).not.toHaveBeenCalled();
  });

  it('Keep local after git never shows a saving state', async () => {
    let release: (value: { success: boolean }) => void = () => {};
    mocks.syncFileCollection.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    render(<ConflictDialog conflict={{ ...conflict, origin: 'git' }} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Keep local' }));
    expect(screen.queryByText(/Saving/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Keep local' })).toBeDisabled();
    release({ success: true });
  });

  it('says what happened once', () => {
    render(
      <ConflictDialog
        conflict={{
          ...conflict,
          unsavedSecrets: true,
          message: 'It changed while you were editing.',
        }}
        onClose={vi.fn()}
      />
    );
    expect(screen.getAllByText(/It changed while you were editing/)).toHaveLength(1);
  });
});
