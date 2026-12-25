import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  problem: null as unknown,
  check: vi.fn(),
  works: vi.fn(),
  api: undefined as unknown,
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/shared/persistence/savedDataCheck', () => ({ checkSavedData: h.check }));
vi.mock('@/lib/shared/persistence/failedWrites', () => ({ databaseWorks: h.works }));
vi.mock('@/lib/shared/platform', () => ({ getElectronAPI: () => h.api }));

import {
  __resetStorageEventsForTests,
  signalReadFailed,
  signalSaveState,
} from '@/lib/shared/persistence/storageEvents';
import { SavedDataNotice } from '../SavedDataNotice';

const savedData = {
  dismiss: vi.fn(async () => undefined),
  restart: vi.fn(async (_choice: string) => undefined),
  resetFiles: vi.fn(async () => ({ folder: '/profile', files: [] as unknown[] })),
  onFileReset: vi.fn((_callback: () => void) => () => undefined),
};
const reload = vi.fn();
const button = (name: string) => screen.getByRole('button', { name });

async function show(problem: unknown) {
  h.problem = problem;
  const view = render(<SavedDataNotice />);
  await screen.findByRole('alertdialog');
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetStorageEventsForTests();
  h.problem = null;
  h.check.mockImplementation(async () => ({ problem: h.problem, optedOutOfErrorReports: false }));
  h.works.mockResolvedValue(false);
  h.api = { savedData };
  vi.stubGlobal('location', { ...window.location, reload });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SavedDataNotice', () => {
  it('shows nothing while all is well, or when the check itself fails', async () => {
    h.check.mockRejectedValueOnce(new Error('no answer'));
    render(<SavedDataNotice />);
    await act(async () => undefined);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('names the folder of a damaged database and restores the copy', async () => {
    await show({ kind: 'lost', folder: '/profile/damaged', copyMadeAt: '2026-12-24T10:00:00Z' });
    expect(screen.getByText('Your saved data was damaged')).toBeTruthy();
    expect(screen.getByText('/profile/damaged')).toBeTruthy();
    fireEvent.click(button('Restore the copy'));
    expect(savedData.restart).toHaveBeenCalledWith('restore');
  });

  it('says why a restart did not happen', async () => {
    await show({ kind: 'lost', folder: '/f', copyMadeAt: '2026-12-24T10:00:00Z' });
    savedData.restart.mockRejectedValueOnce(new Error('There is no copy to restore.'));
    fireEvent.click(button('Restore the copy'));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Could not restart', {
        description: 'There is no copy to restore.',
      })
    );
    savedData.restart.mockRejectedValueOnce('odd');
    fireEvent.click(button('Restore the copy'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
  });

  it('leads to the backup import when there is no copy', async () => {
    const opened = vi.fn();
    window.addEventListener('restura:open-settings', opened);
    await show({ kind: 'lost', folder: '/f' });
    expect(screen.queryByRole('button', { name: 'Restore the copy' })).toBeNull();
    fireEvent.click(button('Restore a backup file'));
    expect((opened.mock.calls[0]?.[0] as CustomEvent).detail).toBe('data');
    expect(savedData.dismiss).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    window.removeEventListener('restura:open-settings', opened);
  });

  it('is gone for good once the user continues empty', async () => {
    await show({ kind: 'lost', folder: '/f' });
    fireEvent.click(button('Continue empty'));
    expect(toast.warning).not.toHaveBeenCalled();
    act(() => signalReadFailed());
    await act(async () => undefined);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('keeps warning after continuing without an openable database', async () => {
    await show({ kind: 'unopenable', folder: '/profile/IndexedDB' });
    fireEvent.click(button('Continue without saving'));
    const [title, options] = toast.warning.mock.calls[0] as [
      string,
      { duration: number; action: { onClick: () => void } },
    ];
    expect(title).toBe('Your changes are not being saved');
    expect(options.duration).toBe(Infinity);
    options.action.onClick();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('offers to set an unopenable database aside, or to try again', async () => {
    await show({ kind: 'unopenable', folder: '/f', copyMadeAt: '2026-12-24T10:00:00Z' });
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    fireEvent.click(button('Set aside and start empty'));
    expect(savedData.restart).toHaveBeenCalledWith('start-empty');
    fireEvent.click(button('Try again'));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('offers only what the web can do', async () => {
    h.api = undefined;
    await show({ kind: 'unopenable', folder: '' });
    expect(screen.queryByRole('button', { name: 'Set aside and start empty' })).toBeNull();
    fireEvent.click(button('Continue without saving'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('loads the data by itself once the database answers again', async () => {
    vi.useFakeTimers();
    h.problem = { kind: 'unopenable', folder: '/f' };
    render(<SavedDataNotice />);
    await act(async () => undefined);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(reload).not.toHaveBeenCalled();
    h.works.mockResolvedValue(true);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('checks again when a store loaded later cannot be read', async () => {
    render(<SavedDataNotice />);
    await act(async () => undefined);
    h.problem = { kind: 'unopenable', folder: '/f' };
    act(() => signalReadFailed());
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
  });

  it('says when saving fails and when it works again, also if it began before', async () => {
    signalSaveState(true);
    render(<SavedDataNotice />);
    expect(toast.error).toHaveBeenCalledWith(
      'Your changes are not being saved',
      expect.objectContaining({ id: 'storage-save-failing', duration: Infinity })
    );
    act(() => signalSaveState(false));
    expect(toast.success).toHaveBeenCalledWith(
      'Saving works again',
      expect.objectContaining({ id: 'storage-save-failing' })
    );
    await act(async () => undefined);
  });

  it('tells when the browser replaced the database while saving failed', async () => {
    render(<SavedDataNotice />);
    await act(async () => undefined);
    act(() => signalSaveState(true));
    expect(h.check).toHaveBeenCalledOnce();
    h.problem = { kind: 'lost', folder: '/f' };
    act(() => signalSaveState(false));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
  });

  it('names every reset store file, now and later', async () => {
    savedData.resetFiles.mockResolvedValue({
      folder: '/profile',
      files: [
        { store: 'restura-secret-handles', keptAs: 'handles.corrupt-1.json' },
        { store: 'something-new', keptAs: 'new.corrupt-1.json' },
      ],
    });
    render(<SavedDataNotice />);
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    const descriptions = toast.error.mock.calls.map(([, options]) => options.description);
    expect(descriptions[0]).toMatch(/Keychain secrets.*handles\.corrupt-1\.json in \/profile/);
    expect(descriptions[1]).toContain('something-new');
    savedData.resetFiles.mockRejectedValueOnce(new Error('closing'));
    act(() => savedData.onFileReset.mock.calls[0]?.[0]());
    await act(async () => undefined);
    expect(savedData.resetFiles).toHaveBeenCalledTimes(2);
  });
});
