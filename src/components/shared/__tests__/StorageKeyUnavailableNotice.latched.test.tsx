import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  keyUnavailable: false,
  quarantined: [] as string[],
  peerChanged: false,
  dbClosed: false,
}));
const toastApi = vi.hoisted(() => ({
  error: vi.fn(),
  warning: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: toastApi }));
vi.mock('@/lib/shared/dexie-storage', () => ({
  STORAGE_KEY_UNAVAILABLE_EVENT: 'restura:storage-key-unavailable',
  isStorageKeyUnavailable: () => state.keyUnavailable,
}));
vi.mock('@/lib/shared/persistence/storageEvents', () => ({
  STORAGE_QUARANTINE_EVENT: 'restura:storage-quarantine',
  STORAGE_PEER_CHANGED_EVENT: 'restura:storage-peer-changed',
  STORAGE_DB_CLOSED_EVENT: 'restura:storage-db-closed',
  getQuarantinedStores: () => state.quarantined,
  hasPeerChanged: () => state.peerChanged,
  isDbClosed: () => state.dbClosed,
}));

import { StorageKeyUnavailableNotice } from '../StorageKeyUnavailableNotice';

describe('StorageKeyUnavailableNotice latched signals', () => {
  beforeEach(() => {
    state.keyUnavailable = false;
    state.quarantined = [];
    state.peerChanged = false;
    state.dbClosed = false;
    toastApi.error.mockClear();
    toastApi.warning.mockClear();
  });

  it('shows nothing and raises no toast when no failure was latched before mount', () => {
    render(<StorageKeyUnavailableNotice />);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(toastApi.error).not.toHaveBeenCalled();
    expect(toastApi.warning).not.toHaveBeenCalled();
  });

  it('opens the blocking dialog immediately when the key was already reported unavailable', () => {
    state.keyUnavailable = true;
    render(<StorageKeyUnavailableNotice />);
    expect(screen.getByText('Saved data is locked')).toBeTruthy();
  });

  it('replays a latched quarantine, naming the affected stores', () => {
    state.quarantined = ['history', 'collections'];
    render(<StorageKeyUnavailableNotice />);
    expect(toastApi.error).toHaveBeenCalledTimes(1);
    const [title, options] = toastApi.error.mock.calls[0]!;
    expect(title).toBe('Some saved data could not be decrypted and was reset');
    expect(options).toMatchObject({ id: 'storage-quarantine', duration: Infinity });
    expect(options.description).toContain('history, collections');
  });

  it('replays a latched peer change as a warning with a reload action', () => {
    state.peerChanged = true;
    render(<StorageKeyUnavailableNotice />);
    expect(toastApi.warning).toHaveBeenCalledWith(
      'Your data was changed in another window',
      expect.objectContaining({
        id: 'storage-peer-changed',
        action: expect.objectContaining({ label: 'Reload' }),
      })
    );
  });

  it('replays a latched closed database as an error', () => {
    state.dbClosed = true;
    render(<StorageKeyUnavailableNotice />);
    expect(toastApi.error).toHaveBeenCalledWith(
      'Restura was updated in another window',
      expect.objectContaining({ id: 'storage-db-closed', duration: Infinity })
    );
  });

  it('raises the matching toast when the live events fire after mount', () => {
    render(<StorageKeyUnavailableNotice />);
    state.quarantined = ['settings'];
    window.dispatchEvent(new Event('restura:storage-quarantine'));
    window.dispatchEvent(new Event('restura:storage-peer-changed'));
    window.dispatchEvent(new Event('restura:storage-db-closed'));
    expect(toastApi.error).toHaveBeenCalledTimes(2);
    expect(toastApi.warning).toHaveBeenCalledTimes(1);
  });

  it('stops listening after unmount', () => {
    const { unmount } = render(<StorageKeyUnavailableNotice />);
    unmount();
    window.dispatchEvent(new Event('restura:storage-peer-changed'));
    expect(toastApi.warning).not.toHaveBeenCalled();
  });
});
