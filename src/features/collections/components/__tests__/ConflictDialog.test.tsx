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
});
