import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../database';
import { __resetDexieStorageStateForTests, createDexieStorage } from '../dexie-storage';
import { databaseWorks, retryFailedWrites } from '../persistence/failedWrites';
import {
  __resetStorageEventsForTests,
  hasReadFailure,
  isSaveFailing,
  STORAGE_SAVE_STATE_EVENT,
  signalDbClosed,
} from '../persistence/storageEvents';
import { registerPeerRehydrator } from '../persistence/writeCoordination';

vi.unmock('@/lib/shared/dexie-storage');

// What Dexie raises once Chromium's backing store has failed on a full disk.
const diskFull = () => Object.assign(new Error('full disk'), { name: 'UnknownError' });
const value = (n: number) => ({ state: { n }, version: 0 });
const stored = async (id: string) =>
  JSON.parse((await db.settings.get(id))?.encryptedData ?? 'null') as unknown;

describe('persist writes that fail', () => {
  const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
  const states: boolean[] = [];
  const record = () => states.push(isSaveFailing());

  beforeEach(async () => {
    await db.clearAllData();
    __resetDexieStorageStateForTests();
    __resetStorageEventsForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    states.length = 0;
    window.addEventListener(STORAGE_SAVE_STATE_EVENT, record);
  });
  afterEach(() => {
    window.removeEventListener(STORAGE_SAVE_STATE_EVENT, record);
    vi.restoreAllMocks();
    vi.useRealTimers();
    __resetDexieStorageStateForTests();
  });

  it('says so once, keeps the newest change of every row, and saves them when it can', async () => {
    const put = vi.spyOn(db.settings, 'put').mockRejectedValue(diskFull());
    await storage.setItem('a', value(1));
    await storage.setItem('a', value(2));
    await storage.setItem('b', value(3));
    expect(states).toEqual([true]);
    expect(await retryFailedWrites()).toBe(false);

    put.mockRestore();
    expect(await retryFailedWrites()).toBe(true);
    expect(await stored('a')).toEqual(value(2));
    expect(await stored('b')).toEqual(value(3));
    expect(states).toEqual([true, false]);
    // Nothing left: asking again writes nothing.
    const again = vi.spyOn(db.settings, 'put');
    expect(await retryFailedWrites()).toBe(true);
    expect(again).not.toHaveBeenCalled();
  });

  it('retries by itself, and a later write that lands also counts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const put = vi.spyOn(db.settings, 'put').mockRejectedValue(diskFull());
    await storage.setItem('a', value(1));
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(isSaveFailing()).toBe(true);
    put.mockRestore();
    await storage.setItem('a', value(9));
    expect(isSaveFailing()).toBe(false);
    expect(await stored('a')).toEqual(value(9));
  });

  it('reopens a database whose connection died', async () => {
    vi.spyOn(db.metadata, 'put').mockRejectedValueOnce(diskFull());
    const close = vi.spyOn(db, 'close');
    expect(await databaseWorks()).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    vi.spyOn(db, 'open').mockRejectedValueOnce(diskFull());
    vi.spyOn(db.metadata, 'put').mockRejectedValueOnce(diskFull());
    expect(await databaseWorks()).toBe(false);
  });

  it('leaves a database closed for an upgrade to the reload', async () => {
    signalDbClosed();
    expect(await databaseWorks()).toBe(false);
    vi.spyOn(db.settings, 'put').mockRejectedValue(diskFull());
    await storage.setItem('a', value(1));
    expect(isSaveFailing()).toBe(false);
  });

  it('does not write a held change over the newer row of another window', async () => {
    let peer: BroadcastChannel | undefined;
    const stop = registerPeerRehydrator('settings', 'a', () => undefined);
    try {
      vi.spyOn(db.settings, 'put').mockRejectedValueOnce(diskFull());
      await storage.setItem('a', value(1));
      peer = new BroadcastChannel('restura-dexie-sync');
      peer.postMessage({ table: 'settings', name: 'a' });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await retryFailedWrites()).toBe(true);
      expect(await stored('a')).toBeNull();
    } finally {
      stop();
      peer?.close();
    }
  });

  it('reports a row that could not be read', async () => {
    vi.spyOn(db.settings, 'get').mockRejectedValueOnce(diskFull());
    await storage.getItem('a');
    expect(hasReadFailure()).toBe(true);
  });
});
