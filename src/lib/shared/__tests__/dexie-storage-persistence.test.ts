import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../database';
import {
  __resetDexieStorageStateForTests,
  createDexieStorage,
  exportDexieData,
  freezePersistence,
  importDexieData,
  inspectDexieBackup,
  unfreezePersistence,
} from '../dexie-storage';
import { encryptValue } from '../encryption';
import {
  __resetKeyProviderForTests,
  ElectronSafeStorageKeyProvider,
  setKeyProvider,
} from '../keyProvider';
import {
  __resetStorageEventsForTests,
  STORAGE_PEER_CHANGED_EVENT,
  STORAGE_QUARANTINE_EVENT,
} from '../persistence/storageEvents';
import { isPersistenceFrozen, registerPeerRehydrator } from '../persistence/writeCoordination';

vi.unmock('@/lib/shared/dexie-storage');

const value = (n: number) => ({ state: { n }, version: 0 });

function useKey(key: string | null) {
  if (key === null) {
    __resetKeyProviderForTests();
    return;
  }
  setKeyProvider(
    new ElectronSafeStorageKeyProvider({
      get: vi.fn(async () => key),
      set: vi.fn(async () => undefined),
      has: vi.fn(async () => true),
    })
  );
}

async function rawRow(table: 'settings' | 'collections', id: string) {
  return (await db[table].get(id)) as { encryptedData: string } | undefined;
}

describe('dexie storage persistence layer', () => {
  beforeEach(async () => {
    await db.clearAllData();
    __resetDexieStorageStateForTests();
    __resetStorageEventsForTests();
    useKey(null);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    __resetDexieStorageStateForTests(); // closes the BroadcastChannel
    unfreezePersistence();
    useKey(null);
    vi.restoreAllMocks();
  });

  describe('S-11 persistence freeze', () => {
    it('drops adapter writes while frozen and resumes after', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
      freezePersistence();
      expect(isPersistenceFrozen()).toBe(true);
      await storage.setItem('frozen', value(1));
      expect(await rawRow('settings', 'frozen')).toBeUndefined();
      unfreezePersistence();
      await storage.setItem('frozen', value(2));
      expect(await rawRow('settings', 'frozen')).toBeDefined();
    });
  });

  describe('S-9 hydration gate', () => {
    it('never writes a snapshot taken before its first getItem completed over the row', async () => {
      await db.settings.put({
        id: 'gate',
        name: 'gate',
        updatedAt: 1,
        encryptedData: JSON.stringify(value(1)),
      } as never);
      const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
      const order: string[] = [];
      const realGet = db.settings.get.bind(db.settings);
      vi.spyOn(db.settings, 'get').mockImplementation(((...args: Parameters<typeof realGet>) =>
        realGet(...args).then(async (r) => {
          await new Promise((res) => setTimeout(res, 30));
          order.push('read-done');
          return r;
        })) as never);
      const realPut = db.settings.put.bind(db.settings);
      vi.spyOn(db.settings, 'put').mockImplementation(((...args: Parameters<typeof realPut>) => {
        order.push('put');
        return realPut(...args);
      }) as never);

      const reading = storage.getItem('gate');
      await storage.setItem('gate', value(2));
      await reading;
      expect(order[0]).toBe('read-done');
      // The snapshot was taken before the row loaded, so it is dropped rather
      // than written over the row (see dexie-storage-hydration-sync.test.ts).
      expect(order).not.toContain('put');
      expect(JSON.parse((await rawRow('settings', 'gate'))?.encryptedData ?? '{}')).toEqual(
        value(1)
      );
    });
  });

  describe('S-8 serialized writes', () => {
    it('never lets an older snapshot land after a newer one', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
      const landed: number[] = [];
      const realPut = db.settings.put.bind(db.settings);
      vi.spyOn(db.settings, 'put').mockImplementation((async (
        ...args: Parameters<typeof realPut>
      ) => {
        const n = JSON.parse((args[0] as { encryptedData: string }).encryptedData).state.n;
        // The first write is slow; a naive adapter would let it land last.
        await new Promise((res) => setTimeout(res, n === 1 ? 40 : 1));
        landed.push(n);
        return realPut(...args);
      }) as never);

      await Promise.all([
        storage.setItem('ord', value(1)),
        storage.setItem('ord', value(2)),
        storage.setItem('ord', value(3)),
      ]);
      expect(landed[landed.length - 1]).toBe(3);
      // The superseded middle snapshot was dropped.
      expect(landed).toEqual([1, 3]);
      const row = await rawRow('settings', 'ord');
      expect(JSON.parse(row?.encryptedData ?? '{}').state.n).toBe(3);
    });
  });

  describe('S-5 quarantine', () => {
    async function seedBadRow(name: string, ciphertext: string) {
      const other = await encryptValue(JSON.stringify(value(9)), 'some-other-key');
      await db.settings.put({
        id: name,
        name,
        updatedAt: 1,
        encryptedData: ciphertext || other,
      } as never);
    }

    it('keeps the first __undecryptable backup, timestamps later ones, and signals the UI', async () => {
      useKey('current-key');
      const events: Event[] = [];
      const listener = (e: Event) => events.push(e);
      window.addEventListener(STORAGE_QUARANTINE_EVENT, listener);
      const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });

      await seedBadRow('q', 'ENC:AAAA');
      await storage.getItem('q');
      const first = await rawRow('settings', 'q__undecryptable');
      expect(first?.encryptedData).toBe('ENC:AAAA');

      await seedBadRow('q', 'ENC:BBBB');
      await storage.getItem('q');
      expect((await rawRow('settings', 'q__undecryptable'))?.encryptedData).toBe('ENC:AAAA');
      const keys = (await db.settings.toCollection().primaryKeys()) as string[];
      const timestamped = keys.filter((k) => k.startsWith('q__undecryptable.'));
      expect(timestamped).toHaveLength(1);
      expect((await rawRow('settings', timestamped[0] as 'q'))?.encryptedData).toBe('ENC:BBBB');

      window.removeEventListener(STORAGE_QUARANTINE_EVENT, listener);
      expect(events).toHaveLength(2);
    });
  });

  describe('S-3 cross-tab coordination', () => {
    function peerWrote(table: string, name: string) {
      const peer = new BroadcastChannel('restura-dexie-sync');
      peer.postMessage({ table, name });
      peer.close();
      return new Promise((res) => setTimeout(res, 30));
    }

    it('a tab told that a peer wrote a row stops overwriting it and raises a notice', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await storage.getItem('shared'); // opens the sync channel for this tab
      await storage.setItem('shared', value(1));
      const events: Event[] = [];
      const listener = (e: Event) => events.push(e);
      window.addEventListener(STORAGE_PEER_CHANGED_EVENT, listener);

      // "Tab B" wrote COLL_B directly to the shared database and announced it.
      await db.collections.put({
        id: 'shared',
        name: 'shared',
        updatedAt: 2,
        encryptedData: JSON.stringify(value(42)),
      } as never);
      await peerWrote('collections', 'shared');

      await storage.setItem('shared', value(2)); // stale tab A
      window.removeEventListener(STORAGE_PEER_CHANGED_EVENT, listener);
      expect(events).toHaveLength(1);
      expect(
        JSON.parse((await rawRow('collections', 'shared'))?.encryptedData ?? '{}').state.n
      ).toBe(42);

      // After re-reading (reload/rehydrate) the tab may write again.
      await storage.getItem('shared');
      await storage.setItem('shared', value(43));
      expect(
        JSON.parse((await rawRow('collections', 'shared'))?.encryptedData ?? '{}').state.n
      ).toBe(43);
    });

    it('rehydrates a registered store when a peer writes, and does not echo-broadcast', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await storage.getItem('reh');
      const rehydrate = vi.fn(async () => {
        await storage.getItem('reh');
        // persist re-writes after merging the hydrated state
        await storage.setItem('reh', value(7));
      });
      registerPeerRehydrator('collections', 'reh', rehydrate);
      const echoes: unknown[] = [];
      const observer = new BroadcastChannel('restura-dexie-sync');
      observer.onmessage = (e) => echoes.push(e.data);

      await peerWrote('collections', 'reh');
      expect(rehydrate).toHaveBeenCalledTimes(1);
      await new Promise((res) => setTimeout(res, 30));
      observer.close();
      // Only the simulated peer's own message; no echo from the rehydrate write.
      expect(echoes).toHaveLength(1);
    });

    it('broadcasts after a successful write', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await storage.getItem('bc');
      const seen: unknown[] = [];
      const observer = new BroadcastChannel('restura-dexie-sync');
      observer.onmessage = (e) => seen.push(e.data);
      await storage.setItem('bc', value(1));
      await new Promise((res) => setTimeout(res, 30));
      observer.close();
      expect(seen).toEqual([{ table: 'collections', name: 'bc' }]);
    });
  });

  describe('S-1 portable backups', () => {
    it('exports decrypted rows that import under a different key', async () => {
      useKey('key-A');
      const a = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await a.getItem('portable');
      await a.setItem('portable', value(5));
      expect((await rawRow('collections', 'portable'))?.encryptedData.startsWith('ENC:')).toBe(
        true
      );

      const backup = await exportDexieData();
      expect(JSON.parse(backup)).toMatchObject({ format: 'restura-backup', version: 2 });
      expect(JSON.parse(backup).manifest.collections.count).toBeGreaterThanOrEqual(0);
      expect(backup).not.toContain('ENC:');

      await db.clearAllData();
      __resetDexieStorageStateForTests();
      useKey('key-B'); // "Clear all data" / reinstall: a different key
      await importDexieData(backup);
      const b = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      expect((await b.getItem('portable'))?.state).toEqual({ n: 5 });
      expect((await rawRow('collections', 'portable'))?.encryptedData.startsWith('ENC:')).toBe(
        true
      );
    });

    it('round-trips an encrypted export and refuses a wrong passphrase, writing nothing', async () => {
      useKey('key-A');
      const a = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await a.getItem('sealed');
      await a.setItem('sealed', value(8));

      const backup = await exportDexieData({ passphrase: 'pw-12345678' });
      expect(JSON.parse(backup).format).toBe('restura-backup-encrypted');
      expect(backup).not.toContain('sealed');

      await db.clearAllData();
      __resetDexieStorageStateForTests();
      useKey('key-B');
      await expect(importDexieData(backup, { passphrase: 'wrong-pass-1' })).rejects.toThrow(
        /passphrase is wrong/
      );
      await expect(importDexieData(backup)).rejects.toThrow(/encrypted/);
      expect(await rawRow('collections', 'sealed')).toBeUndefined();

      await importDexieData(backup, { passphrase: 'pw-12345678' });
      const b = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      expect((await b.getItem('sealed'))?.state).toEqual({ n: 8 });
    });

    it('refuses a tampered v2 backup without writing anything', async () => {
      useKey('key-A');
      const a = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await a.getItem('victim');
      await a.setItem('victim', value(1));
      const doc = JSON.parse(await exportDexieData());
      await db.clearAllData();
      const row = doc.stores.collections.find((r: { id: string }) => r.id === 'victim');
      row.encryptedData = JSON.stringify(value(666));
      await expect(importDexieData(JSON.stringify(doc))).rejects.toThrow(/Integrity check failed/);
      expect(await rawRow('collections', 'victim')).toBeUndefined();
    });

    it('rejects a truncated backup file without writing anything', async () => {
      useKey('key-A');
      const text = await exportDexieData();
      await expect(importDexieData(text.slice(0, text.length - 25))).rejects.toThrow(
        /not a valid Restura backup/
      );
    });

    it('inspects a backup (counts, versions) without importing it', async () => {
      useKey('key-A');
      const a = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await a.getItem('peek');
      await a.setItem('peek', value(1));
      const text = await exportDexieData();
      await db.clearAllData();
      const preview = await inspectDexieBackup(text);
      expect(preview.verified).toBe(true);
      expect(preview.stores.map((s) => s.store)).toContain('collections');
      expect(await rawRow('collections', 'peek')).toBeUndefined();
    });

    it('refuses a legacy encrypted backup made under another key, writing nothing', async () => {
      useKey('key-B');
      const foreign = await encryptValue(JSON.stringify(value(1)), 'key-A');
      const legacy = JSON.stringify({
        version: 6,
        data: {
          collections: [{ id: 'x', name: 'x', updatedAt: 1, encryptedData: foreign }],
          settings: [{ id: 'y', name: 'y', updatedAt: 1, encryptedData: JSON.stringify(value(2)) }],
        },
      });
      await expect(importDexieData(legacy)).rejects.toThrow(/Nothing was imported/);
      expect(await rawRow('collections', 'x')).toBeUndefined();
      expect(await rawRow('settings', 'y')).toBeUndefined();
    });

    it('imports a legacy backup whose ciphertext this install can read', async () => {
      useKey('key-A');
      const mine = await encryptValue(JSON.stringify(value(3)), 'key-A');
      await importDexieData(
        JSON.stringify({
          version: 6,
          data: { collections: [{ id: 'm', name: 'm', updatedAt: 1, encryptedData: mine }] },
        })
      );
      const s = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      expect((await s.getItem('m'))?.state).toEqual({ n: 3 });
    });

    it('rejects non-backup files with a clear error', async () => {
      await expect(importDexieData('not json')).rejects.toThrow(/not a valid Restura backup/);
      await expect(importDexieData('{"version":7}')).rejects.toThrow(/not a valid Restura backup/);
    });
  });
});
