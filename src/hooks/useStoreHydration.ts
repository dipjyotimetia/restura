'use client';

import { useEffect, useState } from 'react';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';

// Hydration normally settles in well under a second; if a store's read fails
// zustand never fires onFinishHydration, so don't gate the workspace forever.
const HYDRATION_TIMEOUT_MS = 10_000;

/**
 * Report when the persisted Zustand stores have finished hydrating from their
 * async backing store (Dexie/IndexedDB on web, encrypted electron-store on
 * desktop). The stores hydrate themselves on creation; this hook only observes
 * that. It must NOT call `rehydrate()` again: a second read would overwrite any
 * edit made in between and race the write path. Components gate on the returned
 * flag to avoid rendering (and editing) against empty pre-hydration state.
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
    const check = () => {
      if (!cancelled && stores.every((store) => store.persist.hasHydrated())) {
        setIsHydrated(true);
      }
    };
    const unsubs = stores.map((store) => store.persist.onFinishHydration(check));
    const timer = setTimeout(() => {
      if (!cancelled) setIsHydrated(true);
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
