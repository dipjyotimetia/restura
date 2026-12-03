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
  exportDexieData: vi.fn(async () => '{}'),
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

async function exportData(): Promise<void> {
  render(<DataSection />);
  await userEvent.click(screen.getByRole('button', { name: /export data/i }));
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

  it('freezes before Import and lifts the freeze when the import is refused', async () => {
    storage.importData.mockRejectedValueOnce(new Error('cannot be restored'));
    render(<DataSection />);
    const input = screen.getByLabelText('Import data file');
    await userEvent.upload(input, new File(['{}'], 'backup.json', { type: 'application/json' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(storage.freeze).toHaveBeenCalled();
    expect(storage.unfreeze).toHaveBeenCalled();
  });
});
