'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';

// Hydration normally settles in well under a second; if a store's read fails
// zustand never fires onFinishHydration, so don't gate the workspace forever.
const HYDRATION_TIMEOUT_MS = 10_000;

export const LATE_HYDRATION_NOTICE =
  'Your saved workspace finished loading late and replaced changes made while it was loading. Check your open tabs and recent edits.';

/**
 * Report when the persisted Zustand stores have finished hydrating from their
 * async backing store (Dexie/IndexedDB on web, encrypted electron-store on
 * desktop). The stores hydrate themselves on creation; this hook only observes
 * that. It must NOT call `rehydrate()` again: a second read would overwrite any
 * edit made in between and race the write path. Components gate on the returned
 * flag to avoid rendering (and editing) against empty pre-hydration state.
 *
 * After HYDRATION_TIMEOUT_MS the gate opens anyway. A store that finishes
 * after that replaces whatever was edited in between with the saved data
 * (keeping the saved data is the safe side: the edits were built on empty
 * defaults and would otherwise be written over it), so the user is told.
 */
export function useStoreHydration() {
  const [isHydrated, setIsHydrated] = useState(false);

  useEffect(() => {
    const stores = [
      useRequestStore,
      useEnvironmentStore,
      useSettingsStore,
      useCollectionStore,
      useHistoryStore,
    ];

    let cancelled = false;
    // Stores still hydrating when the timeout opened the gate.
    let lateStores: typeof stores = [];
    let lateNoticeShown = false;
    const check = () => {
      if (cancelled) return;
      if (!lateNoticeShown && lateStores.some((store) => store.persist.hasHydrated())) {
        lateNoticeShown = true;
        console.warn('[hydration] a store finished hydrating after the workspace opened');
        toast.warning(LATE_HYDRATION_NOTICE, { id: 'late-store-hydration', duration: 15_000 });
      }
      if (stores.every((store) => store.persist.hasHydrated())) {
        setIsHydrated(true);
      }
    };
    const unsubs = stores.map((store) => store.persist.onFinishHydration(check));
    const timer = setTimeout(() => {
      if (cancelled) return;
      lateStores = stores.filter((store) => !store.persist.hasHydrated());
      setIsHydrated(true);
    }, HYDRATION_TIMEOUT_MS);
    check();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      for (const unsub of unsubs) unsub();
    };
  }, []);

  return isHydrated;
}
