import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { db } from '../database';
import {
  __resetDexieStorageStateForTests,
  createDexieStorage,
  freezePersistence,
  unfreezePersistence,
} from '../dexie-storage';
import { __resetKeyProviderForTests } from '../keyProvider';
import {
  createPersistedStore,
  syncPersistedStoreAcrossTabs,
} from '../persistence/createPersistedStore';
import {
  __resetStorageEventsForTests,
  getQuarantinedStores,
  STORAGE_PEER_CHANGED_EVENT,
} from '../persistence/storageEvents';
import { registerPeerRehydrator } from '../persistence/writeCoordination';

vi.unmock('@/lib/shared/dexie-storage');

const value = (n: number, version = 0) => ({ state: { n }, version });

async function seed(table: 'settings' | 'collections' | 'globals', id: string, data: string) {
  await db[table].put({ id, name: id, updatedAt: 1, encryptedData: data } as never);
}

async function stored(table: 'settings' | 'collections' | 'globals', id: string) {
  const row = (await db[table].get(id)) as { encryptedData: string } | undefined;
  return row ? JSON.parse(row.encryptedData) : undefined;
}

function peerWrote(table: string, name: string) {
  const peer = new BroadcastChannel('restura-dexie-sync');
  peer.postMessage({ table, name });
  peer.close();
  return new Promise((res) => setTimeout(res, 30));
}

function observeBroadcasts() {
  const seen: unknown[] = [];
  const observer = new BroadcastChannel('restura-dexie-sync');
  observer.onmessage = (e) => seen.push(e.data);
  return {
    seen,
    close: async () => {
      await new Promise((res) => setTimeout(res, 30));
      observer.close();
    },
  };
}

describe('dexie storage: hydration, quarantine and peer sync', () => {
  beforeEach(async () => {
    await db.clearAllData();
    __resetDexieStorageStateForTests();
    __resetStorageEventsForTests();
    __resetKeyProviderForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    __resetDexieStorageStateForTests();
    unfreezePersistence();
    vi.restoreAllMocks();
  });

  describe('unparseable rows', () => {
    it('backs the row up (never overwriting an earlier backup) before the next write can replace it', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
      await seed('settings', 'p', '{"state":{"n":1');
      await expect(storage.getItem('p')).resolves.toBeNull();
      expect(getQuarantinedStores()).toEqual(['p']);
      const first = (await db.settings.get('p__unparseable')) as { encryptedData: string };
      expect(first.encryptedData).toBe('{"state":{"n":1');

      // The store re-persists defaults: the original stays recoverable.
      await storage.setItem('p', value(0));
      expect(await stored('settings', 'p')).toEqual(value(0));

      await seed('settings', 'p', 'not json either');
      await storage.getItem('p');
      expect(
        ((await db.settings.get('p__unparseable')) as { encryptedData: string }).encryptedData
      ).toBe('{"state":{"n":1');
      const keys = (await db.settings.toCollection().primaryKeys()) as string[];
      expect(keys.filter((k) => k.startsWith('p__unparseable.'))).toHaveLength(1);
    });

    it('blocks writes when the backup could not be made', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
      await seed('settings', 'pb', '{broken');
      const realPut = db.settings.put.bind(db.settings);
      const putSpy = vi.spyOn(db.settings, 'put').mockRejectedValueOnce(new Error('quota'));
      await storage.getItem('pb');
      putSpy.mockImplementation(realPut as never);
      await storage.setItem('pb', value(0));
      expect(((await db.settings.get('pb')) as { encryptedData: string }).encryptedData).toBe(
        '{broken'
      );
    });
  });

  describe('writes issued before hydration finished', () => {
    it('never writes a pre-hydration snapshot over the real row', async () => {
      await seed('settings', 'h', JSON.stringify(value(42)));
      const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
      const reading = storage.getItem('h');
      await storage.setItem('h', value(1)); // built on defaults
      await expect(reading).resolves.toEqual(value(42));
      expect(await stored('settings', 'h')).toEqual(value(42));

      // A write issued after hydration lands normally.
      await storage.setItem('h', value(43));
      expect(await stored('settings', 'h')).toEqual(value(43));
    });

    it('writes a pre-hydration snapshot when there was no row to clobber', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
      const reading = storage.getItem('fresh');
      await storage.setItem('fresh', value(5));
      await reading;
      expect(await stored('settings', 'fresh')).toEqual(value(5));
    });

    it('a zustand store edited before hydration keeps the persisted history on disk', async () => {
      await seed(
        'globals',
        'pre-hyd',
        JSON.stringify({ state: { items: ['old-1', 'old-2'] }, version: 1 })
      );
      const useStore = create<{ items: string[]; add: (i: string) => void }>()(
        persist(
          (set) => ({ items: [], add: (i) => set((s) => ({ items: [i, ...s.items] })) }),
          createPersistedStore<{ items: string[]; add: (i: string) => void }>({
            store: 'globals',
            persistName: 'pre-hyd',
            version: 1,
            steps: [],
            partialize: (s) => ({ items: s.items }),
          })
        )
      );
      useStore.getState().add('new'); // before hydration resolves
      await vi.waitFor(() => expect(useStore.persist.hasHydrated()).toBe(true));
      await new Promise((res) => setTimeout(res, 20));
      expect((await stored('globals', 'pre-hyd')).state.items).toEqual(['old-1', 'old-2']);
    });
  });

  describe('peer sync for factory-built stores', () => {
    function makeStore(name: string) {
      return create<{ n: number; setN: (n: number) => void }>()(
        persist(
          (set) => ({ n: 0, setN: (n) => set({ n }) }),
          createPersistedStore<{ n: number; setN: (n: number) => void }>({
            store: 'globals',
            persistName: name,
            version: 1,
            steps: [],
            partialize: (s) => ({ n: s.n }),
          })
        )
      );
    }

    it('rehydrates on a peer write and keeps writing (no stale latch)', async () => {
      const useStore = makeStore('peer-sync');
      syncPersistedStoreAcrossTabs(useStore);
      await vi.waitFor(() => expect(useStore.persist.hasHydrated()).toBe(true));
      const notices: Event[] = [];
      const onNotice = (e: Event) => notices.push(e);
      window.addEventListener(STORAGE_PEER_CHANGED_EVENT, onNotice);

      await seed('globals', 'peer-sync', JSON.stringify({ state: { n: 9 }, version: 1 }));
      await peerWrote('globals', 'peer-sync');
      await vi.waitFor(() => expect(useStore.getState().n).toBe(9));
      window.removeEventListener(STORAGE_PEER_CHANGED_EVENT, onNotice);
      expect(notices).toHaveLength(0);

      const obs = observeBroadcasts();
      await useStore.getState().setN(10);
      await vi.waitFor(async () => expect((await stored('globals', 'peer-sync')).state.n).toBe(10));
      await obs.close();
      // The edit right after the rehydrate is still announced.
      expect(obs.seen).toEqual([{ table: 'globals', name: 'peer-sync' }]);
    });

    it('without the hook a store keeps the stale latch', async () => {
      const useStore = makeStore('peer-unsynced');
      await vi.waitFor(() => expect(useStore.persist.hasHydrated()).toBe(true));
      await peerWrote('globals', 'peer-unsynced');
      await useStore.getState().setN(3);
      expect(await stored('globals', 'peer-unsynced')).toBeUndefined();
    });
  });

  describe('rehydrate echo suppression', () => {
    it('swallows only the echo, not the next real write', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await storage.getItem('echo');
      registerPeerRehydrator('collections', 'echo', async () => {
        await storage.getItem('echo');
        // Rehydrate found nothing to merge, so it issues no echo write: the old
        // "suppress the next write for 2s" latch then swallowed the user's edit.
      });
      const obs = observeBroadcasts();
      await peerWrote('collections', 'echo');
      await storage.setItem('echo', value(1)); // a real edit, well within 2s
      await obs.close();
      expect(obs.seen).toEqual([
        { table: 'collections', name: 'echo' }, // the simulated peer's message
        { table: 'collections', name: 'echo' }, // our real edit
      ]);
    });

    it('does not broadcast the write the rehydrate itself issues', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await storage.getItem('echo2');
      registerPeerRehydrator('collections', 'echo2', async () => {
        await storage.getItem('echo2');
        await storage.setItem('echo2', value(7));
      });
      const obs = observeBroadcasts();
      await peerWrote('collections', 'echo2');
      await obs.close();
      expect(obs.seen).toHaveLength(1);
      expect(await stored('collections', 'echo2')).toEqual(value(7));
    });
  });

  describe('removeItem', () => {
    it('is dropped while persistence is frozen', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
      await storage.setItem('rm', value(1));
      freezePersistence();
      await storage.removeItem('rm');
      expect(await stored('settings', 'rm')).toEqual(value(1));
    });

    it('is dropped when a peer changed the row', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await storage.getItem('rm-peer');
      await storage.setItem('rm-peer', value(1));
      await peerWrote('collections', 'rm-peer');
      await storage.removeItem('rm-peer');
      expect(await stored('collections', 'rm-peer')).toEqual(value(1));
    });

    it('deletes and broadcasts', async () => {
      const storage = createDexieStorage<{ n: number }>({ tableName: 'collections' });
      await storage.getItem('rm-bc');
      await storage.setItem('rm-bc', value(1));
      const obs = observeBroadcasts();
      await storage.removeItem('rm-bc');
      await obs.close();
      expect(await stored('collections', 'rm-bc')).toBeUndefined();
      expect(obs.seen).toEqual([{ table: 'collections', name: 'rm-bc' }]);
    });
  });

  describe('rows written by a newer build', () => {
    it('loads the row but never downgrades it on disk', async () => {
      const newer = { state: { n: 5, futureField: 'x' }, version: 3 };
      await seed('globals', 'from-future', JSON.stringify(newer));
      const useStore = create<{ n: number; setN: (n: number) => void }>()(
        persist(
          (set) => ({ n: 0, setN: (n) => set({ n }) }),
          createPersistedStore<{ n: number; setN: (n: number) => void }>({
            store: 'globals',
            persistName: 'from-future',
            version: 2,
            steps: [],
            partialize: (s) => ({ n: s.n }),
          })
        )
      );
      await vi.waitFor(() => expect(useStore.persist.hasHydrated()).toBe(true));
      expect(useStore.getState().n).toBe(5);
      await useStore.getState().setN(6);
      await new Promise((res) => setTimeout(res, 20));
      expect(await stored('globals', 'from-future')).toEqual(newer);
    });
  });
});
