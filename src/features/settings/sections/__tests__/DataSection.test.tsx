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
  importData: vi.fn(async () => undefined),
  inspect: vi.fn(),
  exportData: vi.fn(async (_opts?: { passphrase?: string }) => '{}'),
}));

vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('@/hooks/useStorageMonitor', () => ({
  useStorageMonitor: () => ({
    status: { level: 'ok', percentage: 0, totalRecords: 0, message: '' },
    checkStorage: vi.fn(async () => undefined),
    formattedUsed: '0',
    formattedAvailable: '0',
  }),
}));
vi.mock('@/lib/shared/dexie-storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/dexie-storage')>()),
  exportDexieData: storage.exportData,
  inspectDexieBackup: storage.inspect,
  freezePersistence: storage.freeze,
  unfreezePersistence: storage.unfreeze,
  clearDexieStorage: storage.clear,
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
  await userEvent.click(screen.getByRole('button', { name: /export data/i }));
  if (passphrase) {
    await userEvent.type(screen.getByLabelText('Backup passphrase'), passphrase);
    await userEvent.type(screen.getByLabelText('Confirm backup passphrase'), passphrase);
    await userEvent.click(screen.getByRole('button', { name: /export encrypted/i }));
  } else {
    await userEvent.click(screen.getByRole('button', { name: /export unencrypted/i }));
  }
  await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Data exported'));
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
    await userEvent.click(screen.getByRole('button', { name: /export data/i }));
    await userEvent.type(screen.getByLabelText('Backup passphrase'), 'pw-12345678');
    await userEvent.type(screen.getByLabelText('Confirm backup passphrase'), 'pw-12345678');
    await userEvent.click(screen.getByRole('button', { name: /export encrypted/i }));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith('Encrypted backup exported')
    );
    expect(storage.exportData).toHaveBeenCalledWith({ passphrase: 'pw-12345678' });
    expect(toastMock.warning).not.toHaveBeenCalled();
  });

  it('will not export with mismatched passphrases', async () => {
    render(<DataSection />);
    await userEvent.click(screen.getByRole('button', { name: /export data/i }));
    await userEvent.type(screen.getByLabelText('Backup passphrase'), 'pw-12345678');
    await userEvent.type(screen.getByLabelText('Confirm backup passphrase'), 'pw-different');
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
    storage.importData.mockClear();
    toastMock.error.mockClear();
  });

  it('freezes live stores before Clear all data runs and keeps them frozen for the reload', async () => {
    render(<DataSection />);
    await userEvent.click(screen.getByRole('button', { name: /clear all data/i }));
    await userEvent.click(screen.getByRole('button', { name: /^clear all$/i }));
    await waitFor(() => expect(storage.clear).toHaveBeenCalled());
    expect(storage.freeze.mock.invocationCallOrder[0]).toBeLessThan(
      storage.clear.mock.invocationCallOrder[0] as number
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
      screen.getByLabelText('Import data file'),
      new File(['{"format":"restura-backup"}'], 'backup.json', { type: 'application/json' })
    );
  };

  it('shows a preview and writes nothing until the restore is confirmed', async () => {
    storage.inspect.mockResolvedValueOnce(preview);
    await upload();
    expect(await screen.findByText('Restore this backup?')).toBeTruthy();
    expect(screen.getByText('collections')).toBeTruthy();
    expect(screen.getByText('migration will run')).toBeTruthy();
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
    await userEvent.click(await screen.findByRole('button', { name: /^restore$/i }));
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
      ((await screen.findByRole('button', { name: /^restore$/i })) as HTMLButtonElement).disabled
    ).toBe(true);
  });
});
