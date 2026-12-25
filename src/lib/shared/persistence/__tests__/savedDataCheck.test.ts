import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ api: undefined as unknown }));
vi.mock('../../platform', () => ({ getElectronAPI: () => h.api, isElectron: () => true }));

import { db } from '../../database';
import { trackHydrationRead } from '../hydrationGate';
import { checkSavedData } from '../savedDataCheck';
import { __resetStorageEventsForTests, signalReadFailed } from '../storageEvents';

const row = { id: 'x', updatedAt: 1, encryptedData: '{}' };
const report = vi.fn();

describe('checkSavedData', () => {
  beforeEach(async () => {
    await db.clearAllData();
    __resetStorageEventsForTests();
    report.mockReset().mockResolvedValue({ problem: null, optedOutOfErrorReports: false });
    h.api = { savedData: { report } };
  });
  afterEach(() => vi.restoreAllMocks());

  it('reports the rows once the stores have read theirs', async () => {
    await db.settings.put(row);
    await db.metadata.put({ key: 'not user data', value: '' });
    let settle: (value: unknown) => void = () => undefined;
    trackHydrationRead('settings/x', new Promise((resolve) => (settle = resolve)));
    const check = checkSavedData();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(report).not.toHaveBeenCalled();
    settle(null);
    await check;
    expect(report.mock.calls).toEqual([[{ status: 'open', rows: 1 }]]);
  });

  it('reports the first row saved into an empty database, once', async () => {
    await checkSavedData();
    await checkSavedData();
    report.mockClear().mockRejectedValueOnce(new Error('window is closing'));
    await db.settings.put(row);
    await db.history.put({ ...row, timestamp: 1, method: '', url: '' });
    expect(report.mock.calls).toEqual([[{ status: 'open', rows: 1 }]]);
  });

  it('does not take rows in a database made just now for the data of the user', async () => {
    await db.delete();
    await db.open();
    await db.settings.put(row);
    await checkSavedData();
    await checkSavedData();
    expect(report.mock.calls).toEqual([
      [{ status: 'open', rows: 0 }],
      [{ status: 'open', rows: 1 }],
    ]);
  });

  it('reports a database that cannot be read', async () => {
    const [table] = db.tables;
    vi.spyOn(table as object as { count: () => unknown }, 'count').mockRejectedValueOnce('gone');
    await checkSavedData();
    signalReadFailed();
    await checkSavedData();
    expect(report.mock.calls).toEqual([[{ status: 'unopenable' }], [{ status: 'unopenable' }]]);
  });

  it('finds the problem itself on the web', async () => {
    h.api = undefined;
    expect((await checkSavedData()).problem).toBeNull();
    signalReadFailed();
    expect((await checkSavedData()).problem).toEqual({ kind: 'unopenable', folder: '' });
  });
});
