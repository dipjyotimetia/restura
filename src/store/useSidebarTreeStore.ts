/**
 * Which collections and folders of the sidebar the user opened or closed, by
 * id. An id that is not here has the default state (see useTreeCollapse).
 */

import { z } from 'zod';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  createPersistedStore,
  syncPersistedStoreAcrossTabs,
} from '@/lib/shared/persistence/createPersistedStore';

interface SidebarTreeState {
  open: Readonly<Record<string, boolean>>;
  setOpen: (ids: readonly string[], open: boolean) => void;
  /** Forget ids that are gone, once enough have piled up. */
  prune: (existing: ReadonlySet<string>) => void;
}

/** Remembered ids above which `prune` looks for deleted ones. */
export const SIDEBAR_TREE_PRUNE_AT = 2_000;

export const useSidebarTreeStore = create<SidebarTreeState>()(
  persist(
    (set) => ({
      open: {},
      setOpen: (ids, open) =>
        set((state) => {
          if (ids.every((id) => state.open[id] === open)) return state;
          const next = { ...state.open };
          for (const id of ids) next[id] = open;
          return { open: next };
        }),
      prune: (existing) =>
        set((state) => {
          const entries = Object.entries(state.open);
          if (entries.length <= SIDEBAR_TREE_PRUNE_AT) return state;
          const kept = entries.filter(([id]) => existing.has(id));
          return kept.length === entries.length ? state : { open: Object.fromEntries(kept) };
        }),
    }),
    createPersistedStore<SidebarTreeState>({
      store: 'sidebarTree',
      persistName: 'sidebar-tree-storage',
      version: 1,
      steps: [],
      schema: z.looseObject({
        open: z.record(z.string(), z.boolean()),
      }) as unknown as z.ZodType<SidebarTreeState>,
      partialize: (state) => ({ open: state.open }),
    })
  )
);

syncPersistedStoreAcrossTabs(useSidebarTreeStore);
