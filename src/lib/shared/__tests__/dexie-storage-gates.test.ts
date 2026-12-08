import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { db } from '../database';
import { debouncedStorage } from '../debouncedStorage';
import {
  __resetDexieStorageStateForTests,
  createDexieStorage,
  readPersistedItem,
  registerPeerRehydrator,
} from '../dexie-storage';
import { __resetKeyProviderForTests } from '../keyProvider';
import {
  createPersistedStore,
  syncPersistedStoreAcrossTabs,
} from '../persistence/createPersistedStore';
import { guardNewerRows } from '../persistence/newerVersionGuard';
import { __resetStorageEventsForTests } from '../persistence/storageEvents';
import { rowWriteBlockReason } from '../persistence/writeCoordination';

vi.unmock('@/lib/shared/dexie-storage');

type Table = 'settings' | 'collections' | 'globals';
const value = (n: number, version = 0) => ({ state: { n }, version });

async function seed(table: Table, id: string, data: unknown) {
  await db[table].put({ id, name: id, updatedAt: 1, encryptedData: JSON.stringify(data) } as never);
}

async function stored(table: Table, id: string) {
  const row = (await db[table].get(id)) as { encryptedData: string } | undefined;
  return row ? JSON.parse(row.encryptedData) : undefined;
}

function peerWrote(table: string, name: string) {
  const peer = new BroadcastChannel('restura-dexie-sync');
  peer.postMessage({ table, name });
  peer.close();
}

/** Hold the next `get` of `table` until `release` is called. */
function holdNextGet(table: Table) {
  const real = db[table].get.bind(db[table]);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((res) => {
    release = res;
  });
  let started = false;
  vi.spyOn(db[table], 'get').mockImplementationOnce((async (key: string) => {
    started = true;
    await gate;
    return real(key);
  }) as never);
  return { release: () => release(), started: () => started };
}

describe('dexie storage write gates', () => {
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
    vi.restoreAllMocks();
  });

  it('a non-hydration read in flight never drops a concurrent write', async () => {
    await seed('settings', 'mcp', value(1));
    const storage = createDexieStorage<{ n: number }>({ tableName: 'settings' });
    await storage.getItem('mcp'); // the store's hydration, already settled
    const held = holdNextGet('settings');
    const peeking = readPersistedItem(storage, 'mcp');
    await vi.waitFor(() => expect(held.started()).toBe(true));
    const writing = storage.setItem('mcp', value(2)); // a settings edit while polling
    held.release();
    await expect(peeking).resolves.toEqual(value(1));
    await writing;
    expect(await stored('settings', 'mcp')).toEqual(value(2));
  });

  it('a debounced snapshot received before hydration settled is not written over the row', async () => {
    await seed('globals', 'console', value(42));
    const inner = createDexieStorage<{ n: number }>({ tableName: 'globals' });
    const storage = debouncedStorage(inner, 10, 50);
    const reading = storage.getItem('console');
    await storage.setItem('console', value(0)); // built on defaults, flushed after hydration
    await reading;
    await new Promise((res) => setTimeout(res, 40));
    expect(await stored('globals', 'console')).toEqual(value(42));

    await storage.setItem('console', value(43)); // after hydration: written
    await vi.waitFor(async () => expect(await stored('globals', 'console')).toEqual(value(43)));
  });

  it('a write queued before a peer write is skipped and the merged state re-persisted', async () => {
    const storage = createDexieStorage<{ n: number }>({ tableName: 'collections' });
    await storage.getItem('q');
    const repersist = vi.fn(async () => undefined);
    registerPeerRehydrator('collections', 'q', () => storage.getItem('q'), repersist);

    const realPut = db.collections.put.bind(db.collections);
    let releasePut: () => void = () => undefined;
    const putGate = new Promise<void>((res) => {
      releasePut = res;
    });
    const putSpy = vi.spyOn(db.collections, 'put').mockImplementationOnce((async (row: never) => {
      await putGate;
      return realPut(row);
    }) as never);

    const first = storage.setItem('q', value(1)); // in flight
    await vi.waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    const second = storage.setItem('q', value(2)); // queued behind it
    await seed('collections', 'q', value(9)); // the peer's row
    peerWrote('collections', 'q');
    await new Promise((res) => setTimeout(res, 30));
    releasePut();
    await Promise.all([first, second]);

    expect(
      putSpy.mock.calls.some(
        ([row]) => (row as { encryptedData: string }).encryptedData === JSON.stringify(value(2))
      )
    ).toBe(false);
    await vi.waitFor(() => expect(repersist).toHaveBeenCalledTimes(1));
  });

  it('an edit made during a peer rehydrate is re-persisted once the rehydrate settles', async () => {
    type S = { n: number; local: string; setLocal: (l: string) => void };
    await seed('globals', 'peer-edit', { state: { n: 1, local: 'a' }, version: 1 });
    const base = createPersistedStore<S>({
      store: 'globals',
      persistName: 'peer-edit',
      version: 1,
      steps: [],
      partialize: (s) => ({ n: s.n, local: s.local }),
    });
    const useStore = create<S>()(
      persist((set) => ({ n: 0, local: '', setLocal: (local) => set({ local }) }), {
        ...base,
        // A custom merge that keeps the local field (like settings/console do).
        merge: (persisted, current) =>
          current.local
            ? { ...current, n: (persisted as Partial<S>).n ?? current.n }
            : { ...current, ...(persisted as Partial<S>) },
      })
    );
    syncPersistedStoreAcrossTabs(useStore);
    await vi.waitFor(() => expect(useStore.persist.hasHydrated()).toBe(true));
    await new Promise((res) => setTimeout(res, 20));

    await seed('globals', 'peer-edit', { state: { n: 9, local: 'a' }, version: 1 });
    const held = holdNextGet('globals');
    peerWrote('globals', 'peer-edit');
    await vi.waitFor(() => expect(held.started()).toBe(true));
    useStore.getState().setLocal('b'); // snapshot issued before the rehydrate read settled
    held.release();

    await vi.waitFor(async () =>
      expect((await stored('globals', 'peer-edit')).state).toEqual({ n: 9, local: 'b' })
    );
    expect(useStore.getState()).toMatchObject({ n: 9, local: 'b' });
  });

  it('a hand-wired migrate never writes back a row from a newer build', async () => {
    const newer = { state: { n: 5, future: true }, version: 7 };
    await seed('settings', 'hand-wired', newer);
    const migrate = vi.fn((state: unknown) => ({ ...(state as object), n: 0 }));
    type S = { n: number; setN: (n: number) => void };
    const useStore = create<S>()(
      persist((set) => ({ n: 0, setN: (n) => set({ n }) }), {
        name: 'hand-wired',
        version: 2,
        storage: createDexieStorage<S>({ tableName: 'settings' }),
        migrate: guardNewerRows('settings', 'hand-wired', 2, migrate) as never,
      })
    );
    await vi.waitFor(() => expect(useStore.persist.hasHydrated()).toBe(true));
    expect(migrate).not.toHaveBeenCalled();
    expect(useStore.getState().n).toBe(5);
    useStore.getState().setN(6);
    await new Promise((res) => setTimeout(res, 20));
    expect(await stored('settings', 'hand-wired')).toEqual(newer);
    expect(rowWriteBlockReason('settings/hand-wired')).toMatch(/newer version/);
  });
});
