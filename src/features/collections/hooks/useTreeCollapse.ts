import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useSidebarTreeStore } from '@/store/useSidebarTreeStore';
import type { Collection } from '@/types';
import { collapseState } from '../lib/treeCollapse';
import { COLLAPSE_ALL_TREE_EVENT, EXPAND_ALL_TREE_EVENT } from '../lib/treeEvents';

/**
 * Open and closed rows of the collection tree, remembered across restarts. A
 * collection counts as large by its size when it was first seen in this
 * session, so adding one request never closes its folders under the user.
 * Every callback is stable, which keeps the memoized tree rows from re-rendering.
 */
export function useTreeCollapse(collections: readonly Collection[]) {
  const open = useSidebarTreeStore((s) => s.open);
  const setOpen = useSidebarTreeStore((s) => s.setOpen);
  const largeRef = useRef(new Map<string, boolean>());
  const state = useMemo(
    () => collapseState(collections, open, largeRef.current),
    [collections, open]
  );
  const latest = useRef(state);
  latest.current = state;

  const toggle = useCallback(
    (id: string) => {
      const { collapsedCollections, collapsedFolders } = latest.current;
      setOpen([id], collapsedCollections.has(id) || collapsedFolders.has(id));
      useSidebarTreeStore.getState().prune(new Set(latest.current.ids));
    },
    [setOpen]
  );

  /** Open every row of `ids` that is closed. */
  const expand = useCallback(
    (ids: readonly string[]) => {
      const { collapsedCollections, collapsedFolders } = latest.current;
      const closed = ids.filter((id) => collapsedCollections.has(id) || collapsedFolders.has(id));
      if (closed.length > 0) setOpen(closed, true);
    },
    [setOpen]
  );

  useEffect(() => {
    const collapse = () => setOpen(latest.current.ids, false);
    const expandAll = () => setOpen(latest.current.ids, true);
    window.addEventListener(COLLAPSE_ALL_TREE_EVENT, collapse);
    window.addEventListener(EXPAND_ALL_TREE_EVENT, expandAll);
    return () => {
      window.removeEventListener(COLLAPSE_ALL_TREE_EVENT, collapse);
      window.removeEventListener(EXPAND_ALL_TREE_EVENT, expandAll);
    };
  }, [setOpen]);

  return {
    collapsedCollections: state.collapsedCollections,
    collapsedFolders: state.collapsedFolders,
    toggle,
    expand,
  };
}
