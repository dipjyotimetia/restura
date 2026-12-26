import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastMock = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn() }));
const provider = vi.hoisted(() => ({ encrypted: false, throws: false }));
const downloadBlob = vi.hoisted(() => vi.fn());
const storage = vi.hoisted(() => ({
  freeze: vi.fn(),
  unfreeze: vi.fn(),
  clear: vi.fn(async () => undefined),
  secureDelete: vi.fn(async () => undefined),
  importData: vi.fn(async () => undefined),
  inspect: vi.fn(),
  exportData: vi.fn(async (_opts?: { passphrase?: string }) => '{}'),
}));

vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('@/hooks/useStorageMonitor', () => ({
  useStorageMonitor: () => ({
    status: { level: 'ok', percentage: 0, totalRecords: 0, message: '' },
    checkStorage: vi.fn(async () => undefined),
  }),
}));
vi.mock('@/lib/shared/dexie-storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/dexie-storage')>()),
  exportDexieData: storage.exportData,
  inspectDexieBackup: storage.inspect,
  freezePersistence: storage.freeze,
  unfreezePersistence: storage.unfreeze,
  clearDexieStorage: storage.clear,
  secureDeleteAllDexieData: storage.secureDelete,
  importDexieData: storage.importData,
}));
vi.mock('@/lib/shared/file-utils', () => ({ downloadBlob }));
vi.mock('@/lib/shared/keyProvider', () => ({
  getKeyProvider: () => {
    if (provider.throws) throw new Error('not ready');
    return { isEncrypted: () => provider.encrypted };
  },
}));

import { DataSection } from '../DataSection';

async function exportData(passphrase?: string): Promise<void> {
  render(<DataSection />);
  await userEvent.click(screen.getByRole('button', { name: /^export backup$/i }));
  if (passphrase) {
    await userEvent.type(screen.getByLabelText('Passphrase (optional)'), passphrase);
    await userEvent.type(screen.getByLabelText('Confirm passphrase'), passphrase);
    await userEvent.click(screen.getByRole('button', { name: /export encrypted/i }));
  } else {
    await userEvent.click(screen.getByRole('button', { name: /export unencrypted/i }));
  }
  await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Backup exported'));
}

describe('data backup export', () => {
  beforeEach(() => {
    toastMock.warning.mockClear();
    toastMock.success.mockClear();
    provider.encrypted = false;
    provider.throws = false;
  });

  it('says an unencrypted backup can contain credentials', async () => {
    await exportData();
    expect(downloadBlob).toHaveBeenCalled();
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
    const [message] = toastMock.warning.mock.calls[0] as [string];
    expect(message).toMatch(/not encrypted/i);
    expect(message).toMatch(/credentials/i);
  });

  it('still warns when records are encrypted at rest, because the export is decrypted', async () => {
    provider.encrypted = true;
    await exportData();
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
  });

  it('warns when the storage mode cannot be determined', async () => {
    provider.throws = true;
    await exportData();
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
  });

  it('passes the passphrase to the export and skips the plaintext warning', async () => {
    storage.exportData.mockClear();
    render(<DataSection />);
    await userEvent.click(screen.getByRole('button', { name: /^export backup$/i }));
    await userEvent.type(screen.getByLabelText('Passphrase (optional)'), 'pw-12345678');
    await userEvent.type(screen.getByLabelText('Confirm passphrase'), 'pw-12345678');
    await userEvent.click(screen.getByRole('button', { name: /export encrypted/i }));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith('Encrypted backup exported')
    );
    expect(storage.exportData).toHaveBeenCalledWith({ passphrase: 'pw-12345678' });
    expect(toastMock.warning).not.toHaveBeenCalled();
  });

  it('will not export with mismatched passphrases', async () => {
    render(<DataSection />);
    await userEvent.click(screen.getByRole('button', { name: /^export backup$/i }));
    await userEvent.type(screen.getByLabelText('Passphrase (optional)'), 'pw-12345678');
    await userEvent.type(screen.getByLabelText('Confirm passphrase'), 'pw-different');
    expect(screen.getByText(/do not match/i)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: /export encrypted/i }) as HTMLButtonElement).disabled
    ).toBe(true);
  });
});

describe('persistence freeze around destructive actions (S-11)', () => {
  beforeEach(() => {
    storage.freeze.mockClear();
    storage.unfreeze.mockClear();
    storage.clear.mockClear();
    storage.secureDelete.mockClear();
    toastMock.success.mockClear();
    storage.importData.mockClear();
    toastMock.error.mockClear();
  });

  it('freezes live stores before Delete all data runs and keeps them frozen for the reload', async () => {
    render(<DataSection />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete all data' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete data' }));
    await waitFor(() => expect(storage.clear).toHaveBeenCalled());
    expect(storage.secureDelete).not.toHaveBeenCalled();
    expect(storage.freeze.mock.invocationCallOrder[0]).toBeLessThan(
      storage.clear.mock.invocationCallOrder[0] as number
    );
    expect(storage.unfreeze).not.toHaveBeenCalled();
  });

  it('overwrites before it deletes when the confirmation says so, and only then', async () => {
    render(<DataSection />);
    const overwrite = () => screen.getByRole('checkbox', { name: /overwrite every record/i });
    await userEvent.click(screen.getByRole('button', { name: 'Delete all data' }));
    await userEvent.click(overwrite());
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // Asked again: the choice does not carry over from the question that was cancelled.
    await userEvent.click(screen.getByRole('button', { name: 'Delete all data' }));
    expect(overwrite()).not.toBeChecked();
    expect(storage.secureDelete).not.toHaveBeenCalled();

    await userEvent.click(overwrite());
    await userEvent.click(screen.getByRole('button', { name: 'Delete data' }));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith('All data overwritten and deleted. Reloading…')
    );
    expect(storage.secureDelete).toHaveBeenCalledOnce();
    expect(storage.clear).not.toHaveBeenCalled();
    expect(storage.freeze.mock.invocationCallOrder[0]).toBeLessThan(
      storage.secureDelete.mock.invocationCallOrder[0] as number
    );
    expect(storage.unfreeze).not.toHaveBeenCalled();
  });

  const preview = {
    source: 'v2',
    verified: true,
    stores: [
      {
        store: 'collections',
        items: 3,
        persistVersion: 3,
        currentVersion: 4,
        migration: 'will-run',
      },
    ],
    blocker: null,
  };
  const upload = async () => {
    render(<DataSection />);
    await userEvent.upload(
      screen.getByLabelText('Backup file'),
      new File(['{"format":"restura-backup"}'], 'backup.json', { type: 'application/json' })
    );
  };

  it('shows a preview and writes nothing until the restore is confirmed', async () => {
    storage.inspect.mockResolvedValueOnce(preview);
    await upload();
    expect(await screen.findByText('Restore this backup?')).toBeTruthy();
    expect(screen.getByText('Collections')).toBeTruthy();
    expect(screen.getByText('Will be upgraded')).toBeTruthy();
    expect(storage.importData).not.toHaveBeenCalled();
    expect(storage.freeze).not.toHaveBeenCalled();
  });

  it('cancelling the preview imports nothing', async () => {
    storage.inspect.mockResolvedValueOnce(preview);
    await upload();
    await userEvent.click(await screen.findByRole('button', { name: /^cancel$/i }));
    expect(storage.importData).not.toHaveBeenCalled();
    expect(storage.freeze).not.toHaveBeenCalled();
  });

  it('freezes before Import and lifts the freeze when the import is refused', async () => {
    storage.inspect.mockResolvedValueOnce(preview);
    storage.importData.mockRejectedValueOnce(new Error('cannot be restored'));
    await upload();
    await userEvent.click(await screen.findByRole('button', { name: /^restore backup$/i }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(storage.freeze).toHaveBeenCalled();
    expect(storage.unfreeze).toHaveBeenCalled();
  });

  it('reports a tampered or truncated file and never freezes or imports', async () => {
    storage.inspect.mockRejectedValueOnce(new Error('Integrity check failed for "cookies"'));
    await upload();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(storage.freeze).not.toHaveBeenCalled();
    expect(storage.importData).not.toHaveBeenCalled();
  });

  it('disables Restore when the backup is from a newer app', async () => {
    storage.inspect.mockResolvedValueOnce({
      ...preview,
      blocker: 'This backup was made by a newer Restura.',
    });
    await upload();
    expect(
      ((await screen.findByRole('button', { name: /^restore backup$/i })) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it('opens each step in place, and Escape leaves the step only', async () => {
    const onEscape = vi.fn();
    document.addEventListener('keydown', onEscape);
    render(<DataSection />);
    const button = screen.getByRole('button', { name: 'Export backup' });
    await userEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText('Passphrase (optional)')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByLabelText('Passphrase (optional)')).toBeNull();
    expect(button).toHaveFocus();
    expect(onEscape).not.toHaveBeenCalled();
    document.removeEventListener('keydown', onEscape);
  });

  it('asks for the passphrase of an encrypted backup before it reads it', async () => {
    storage.inspect.mockClear();
    storage.inspect.mockResolvedValueOnce(preview);
    render(<DataSection />);
    await userEvent.upload(
      screen.getByLabelText('Backup file'),
      new File(['{"format":"restura-backup-encrypted"}'], 'backup.json', {
        type: 'application/json',
      })
    );
    await userEvent.type(await screen.findByLabelText('Backup passphrase'), 'pw-12345678');
    expect(storage.inspect).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Unlock backup' }));
    expect(await screen.findByText('Restore this backup?')).toBeInTheDocument();
    expect(storage.inspect).toHaveBeenCalledWith(expect.any(String), {
      passphrase: 'pw-12345678',
    });
    expect(screen.queryByLabelText('Backup passphrase')).toBeNull();
  });
});
