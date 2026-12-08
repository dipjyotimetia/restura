import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

vi.unmock('@/lib/shared/dexie-storage');

function peerWrote(table: string, name: string) {
  const peer = new BroadcastChannel('restura-dexie-sync');
  peer.postMessage({ table, name });
  peer.close();
}

describe('peer sync on real stores', () => {
  it('the globals store picks up another tab’s write and keeps saving its own', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { db } = await import('../database');
    const { useGlobalsStore } = await import('@/store/useGlobalsStore');
    await vi.waitFor(() => expect(useGlobalsStore.persist.hasHydrated()).toBe(true));

    // "Tab B" saves a variable and announces it.
    await db.globals.put({
      id: 'globals-storage',
      name: 'globals-storage',
      updatedAt: 2,
      encryptedData: JSON.stringify({ state: { vars: { fromPeer: '1' } }, version: 1 }),
    } as never);
    peerWrote('globals', 'globals-storage');
    await vi.waitFor(() => expect(useGlobalsStore.getState().vars).toEqual({ fromPeer: '1' }));

    // This tab's next edit is still saved (no stale latch).
    useGlobalsStore.getState().set('mine', '2');
    await vi.waitFor(async () => {
      const row = (await db.globals.get('globals-storage')) as { encryptedData: string };
      expect(JSON.parse(row.encryptedData).state.vars).toEqual({ fromPeer: '1', mine: '2' });
    });
  });

  it('a peer rehydrate keeps top-level fields the store does not persist', async () => {
    const { db } = await import('../database');
    const { createPersistedStore, syncPersistedStoreAcrossTabs } = await import(
      '../persistence/createPersistedStore'
    );
    type S = { saved: number; live: string; setLive: (l: string) => void };
    const useStore = create<S>()(
      persist(
        (set) => ({ saved: 0, live: 'idle', setLive: (live) => set({ live }) }),
        createPersistedStore<S>({
          store: 'globals',
          persistName: 'peer-live',
          version: 1,
          steps: [],
          partialize: (s) => ({ saved: s.saved }),
        })
      )
    );
    syncPersistedStoreAcrossTabs(useStore);
    await vi.waitFor(() => expect(useStore.persist.hasHydrated()).toBe(true));
    useStore.getState().setLive('connected');
    // Let this tab's own write (of `saved: 0`) land before the peer's.
    await vi.waitFor(async () => expect(await db.globals.get('peer-live')).toBeDefined());

    await db.globals.put({
      id: 'peer-live',
      name: 'peer-live',
      updatedAt: 2,
      encryptedData: JSON.stringify({ state: { saved: 5 }, version: 1 }),
    } as never);
    peerWrote('globals', 'peer-live');
    await vi.waitFor(() => expect(useStore.getState().saved).toBe(5));
    expect(useStore.getState().live).toBe('connected');
  });
});
