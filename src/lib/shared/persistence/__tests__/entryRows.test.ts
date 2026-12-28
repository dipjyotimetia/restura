// One row per history entry, through the real adapter on fake-indexeddb.
import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorageValue } from 'zustand/middleware';

vi.unmock('@/lib/shared/dexie-storage');

const keyState = vi.hoisted(() => ({ encrypted: false }));
vi.mock('../../keyProvider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../keyProvider')>();
  return {
    ...actual,
    getKeyProvider: () => ({
      isEncrypted: () => keyState.encrypted,
      getKey: async () => 'test-key',
    }),
  };
});

import { db } from '@/lib/shared/database';
import {
  __resetDexieStorageStateForTests,
  dexieStorageAdapters,
  exportDexieData,
  freezePersistence,
  importDexieData,
  inspectDexieBackup,
  unfreezePersistence,
} from '@/lib/shared/dexie-storage';
import { readPersistedItem } from '../hydrationGate';
import { STORAGE_QUARANTINE_EVENT } from '../storageEvents';

const NAME = 'history-storage';
interface Entry {
  id: string;
  body: string;
}
type Value = StorageValue<unknown>;
const entry = (i: number): Entry => ({ id: `h-${i}`, body: `body-${i}` });
const value = (history: unknown[], version = 6): Value => ({
  state: { history, favorites: ['h-1'], pageSize: 20 },
  version,
});
const historyOf = (v: Value | null) =>
  ((v?.state as { history: Entry[] } | undefined)?.history ?? []).map((e) => e.id);
const rowIds = async () => (await db.history.toCollection().primaryKeys()).sort();
const entryRowCount = async () => (await rowIds()).filter((id) => id.startsWith(`${NAME}#`)).length;
/** A fresh adapter knows nothing about the disk, like the app after a restart. */
const open = () => dexieStorageAdapters.history();

describe('one row per history entry', () => {
  beforeEach(async () => {
    __resetDexieStorageStateForTests();
    unfreezePersistence();
    keyState.encrypted = false;
    await db.clearAllData();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await db.delete();
  });

  it('writes only the new entry on a send, whatever the length of the history', async () => {
    const storage = open();
    const old = Array.from({ length: 120 }, (_, i) => entry(i));
    await storage.setItem(NAME, value(old));
    expect(await entryRowCount()).toBe(120);

    const put = vi.spyOn(db.history, 'bulkPut');
    await storage.setItem(NAME, value([entry(500), ...old]));
    const rows = put.mock.calls.flatMap(([records]) => [...records]);
    expect(rows).toHaveLength(2); // the entry and the list
    expect(rows.filter((r) => r.encryptedData.includes('body-'))).toHaveLength(1);
    expect(await entryRowCount()).toBe(121);
    expect(historyOf(await open().getItem(NAME))).toEqual(['h-500', ...old.map((e) => e.id)]);
  });

  it('writes nothing again after a restart but the new entry, and deletes evicted ones', async () => {
    await open().setItem(NAME, value([entry(1), entry(2), entry(3)]));
    const storage = open();
    const loaded = (await storage.getItem(NAME)) as Value;
    const kept = (loaded.state as { history: Entry[] }).history.slice(0, 2);

    const put = vi.spyOn(db.history, 'bulkPut');
    await storage.setItem(NAME, value([entry(9), ...kept]));
    expect(put.mock.calls.flatMap(([records]) => records)).toHaveLength(2);
    expect(await entryRowCount()).toBe(3);
    expect(historyOf(await open().getItem(NAME))).toEqual(['h-9', 'h-1', 'h-2']);
  });

  it('keeps the rest of the state and an entry listed twice', async () => {
    const twice = entry(1);
    await open().setItem(NAME, value([twice, twice]));
    expect(await entryRowCount()).toBe(1);
    const back = (await open().getItem(NAME)) as Value;
    expect(back.version).toBe(6);
    expect(back).not.toHaveProperty('rows');
    expect(back.state).toMatchObject({ favorites: ['h-1'], pageSize: 20 });
    expect(historyOf(back)).toEqual(['h-1', 'h-1']);
  });

  it('reads the single row of an older version and splits it with the next write', async () => {
    const old = value([entry(1), entry(2)], 5);
    await db.history.put({
      id: NAME,
      timestamp: 0,
      method: '',
      url: '',
      encryptedData: JSON.stringify(old),
    });
    const storage = open();
    const loaded = (await storage.getItem(NAME)) as Value;
    expect(loaded).toEqual(old);
    await storage.setItem(NAME, { ...loaded, version: 6 });
    expect(await entryRowCount()).toBe(2);
    expect((await db.history.get(NAME))?.encryptedData).not.toContain('body-1');
    expect(historyOf(await open().getItem(NAME))).toEqual(['h-1', 'h-2']);
  });

  it('writes every entry again when the row on disk is not the one it knows', async () => {
    const storage = open();
    const history = [entry(1), entry(2)];
    await storage.setItem(NAME, value(history));
    await db.clearAllData();
    await storage.setItem(NAME, value([entry(3), ...history]));
    expect(historyOf(await open().getItem(NAME))).toEqual(['h-3', 'h-1', 'h-2']);
  });

  it('encrypts entry rows where the store row is encrypted', async () => {
    keyState.encrypted = true;
    await open().setItem(NAME, value([entry(1), entry(2)]));
    const rows = await db.history.toArray();
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.encryptedData.startsWith('ENC:')).toBe(true);
    expect(historyOf(await open().getItem(NAME))).toEqual(['h-1', 'h-2']);
  });

  it('sets one unreadable entry aside and keeps the others', async () => {
    await open().setItem(NAME, value([entry(1), entry(2), entry(3)]));
    const ids = (await rowIds()).filter((id) => id.startsWith(`${NAME}#`));
    const broken = ids[0] as string;
    await db.history.update(broken, { encryptedData: '{not json' });
    const quarantined = vi.fn();
    window.addEventListener(STORAGE_QUARANTINE_EVENT, quarantined);

    // A read without side effects moves nothing.
    expect(historyOf(await readPersistedItem(open(), NAME))).toHaveLength(2);
    expect(quarantined).not.toHaveBeenCalled();
    expect(await rowIds()).toContain(broken);

    const storage = open();
    const loaded = (await storage.getItem(NAME)) as Value;
    window.removeEventListener(STORAGE_QUARANTINE_EVENT, quarantined);
    expect(quarantined).toHaveBeenCalledOnce();
    expect(historyOf(loaded)).toHaveLength(2);
    expect(await rowIds()).toContain(`${broken}__unparseable`);
    expect(await rowIds()).not.toContain(broken);
    // The set-aside copy survives later writes and a row that is gone is skipped.
    await db.history.delete(ids[1] as string);
    await storage.setItem(NAME, value([entry(4)]));
    expect(await rowIds()).toContain(`${broken}__unparseable`);
    expect(historyOf(await open().getItem(NAME))).toEqual(['h-4']);
  });

  it('clearing deletes the entry rows, and removeItem leaves none', async () => {
    const storage = open();
    await storage.setItem(NAME, value([entry(1), entry(2)]));
    await storage.setItem(NAME, value([]));
    expect(await rowIds()).toEqual([NAME]);
    await storage.setItem(NAME, value([entry(1)]));
    await storage.removeItem(NAME);
    expect(await rowIds()).toEqual([]);
  });

  it('keeps the entry rows of a list that was set aside', async () => {
    await open().setItem(NAME, value([entry(1)]));
    await db.history.update(NAME, { encryptedData: 'broken' });
    const storage = open();
    expect(await storage.getItem(NAME)).toBeNull();
    await storage.setItem(NAME, value([entry(2)]));
    expect(await entryRowCount()).toBe(2);
    expect(historyOf(await open().getItem(NAME))).toEqual(['h-2']);
  });

  it('a write broken off half way leaves the old history, and the next one cleans up', async () => {
    const storage = open();
    await storage.setItem(NAME, value([entry(1)]));
    const many = Array.from({ length: 60 }, (_, i) => entry(100 + i));
    const bulkPut = db.history.bulkPut.bind(db.history);
    vi.spyOn(db.history, 'bulkPut').mockImplementationOnce(((records: never) => {
      freezePersistence();
      return bulkPut(records);
    }) as never);
    await storage.setItem(NAME, value(many));
    unfreezePersistence();
    expect(await entryRowCount()).toBe(26);
    expect(historyOf(await open().getItem(NAME))).toEqual(['h-1']);
    await storage.setItem(NAME, value([entry(2)]));
    expect(await entryRowCount()).toBe(1);
  });

  it('a first split broken off half way keeps the old row, and tries do not pile up', async () => {
    const many = Array.from({ length: 60 }, (_, i) => entry(i));
    const oldRow = JSON.stringify(value(many, 5));
    await db.history.put({
      id: NAME,
      timestamp: 0,
      method: '',
      url: '',
      encryptedData: oldRow,
    });
    for (let start = 0; start < 3; start++) {
      __resetDexieStorageStateForTests();
      const storage = open();
      const loaded = (await storage.getItem(NAME)) as Value;
      expect(historyOf(loaded)).toHaveLength(60);
      // Two of three groups land, then the disk is full; twice per start.
      for (let attempt = 0; attempt < 2; attempt++) {
        const bulkPut = db.history.bulkPut.bind(db.history);
        const put = vi.spyOn(db.history, 'bulkPut');
        put.mockImplementationOnce(bulkPut as never);
        put.mockImplementationOnce(bulkPut as never);
        put.mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'));
        await storage.setItem(NAME, { ...loaded, version: 6 });
        put.mockRestore();
      }
      expect((await db.history.get(NAME))?.encryptedData).toBe(oldRow);
      expect(await entryRowCount()).toBe(50);
    }
    __resetDexieStorageStateForTests();
    const storage = open();
    const loaded = (await storage.getItem(NAME)) as Value;
    await storage.setItem(NAME, { ...loaded, version: 6 });
    expect(await entryRowCount()).toBe(60);
    expect(historyOf(await open().getItem(NAME))).toEqual(many.map((e) => e.id));
  });

  it('blocks writes when an unreadable entry cannot be set aside', async () => {
    await open().setItem(NAME, value([entry(1), entry(2)]));
    const broken = (await rowIds()).find((id) => id.startsWith(`${NAME}#`)) as string;
    await db.history.update(broken, { encryptedData: 'null' });
    vi.spyOn(db.history, 'put').mockRejectedValue(new Error('disk'));
    const storage = open();
    expect(await storage.getItem(NAME)).toBeNull();
    vi.mocked(db.history.put).mockRestore();
    await storage.setItem(NAME, value([entry(3)]));
    expect((await db.history.get(broken))?.encryptedData).toBe('null');
    expect(await entryRowCount()).toBe(2);
  });

  it('a backup counts, restores and sweeps the entries', async () => {
    await open().setItem(NAME, value([entry(1), entry(2)]));
    const backup = await exportDexieData();
    const preview = await inspectDexieBackup(backup);
    // Two entries and one favorite.
    expect(preview.stores.find((s) => s.store === 'history')).toMatchObject({
      items: 3,
      persistVersion: 6,
    });
    await db.clearAllData();
    await open().setItem(NAME, value([entry(7)]));
    await importDexieData(backup);
    const storage = open();
    expect(historyOf(await storage.getItem(NAME))).toEqual(['h-1', 'h-2']);
    await storage.setItem(NAME, value([entry(8)]));
    expect(await entryRowCount()).toBe(1);
  });

  it('keeps a state without the list as it is', async () => {
    await open().setItem(NAME, { state: { pageSize: 5 }, version: 6 });
    expect(await open().getItem(NAME)).toEqual({ state: { pageSize: 5, history: [] }, version: 6 });
  });
});
