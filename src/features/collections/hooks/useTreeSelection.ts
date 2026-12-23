import { useCallback, useRef, useState } from 'react';
import type { Collection } from '@/types';
import { selectionKey } from '../components/CollectionTree';
import { visibleItemIds } from '../lib/names';

/**
 * Multi-select in the collection tree: `${collectionId}:${itemId}` keys, toggled by
 * cmd/ctrl-click and ranged by shift-click. `shown` and `collapsedFolders` are the
 * tree as displayed (pruned by a search), so a range never takes in a hidden row,
 * and a new search drops the selection: "Delete selected" only removes what is seen.
 * Every callback is stable, which keeps the memoized tree rows from re-rendering.
 */
export function useTreeSelection(
  shown: Collection[],
  collapsedFolders: Set<string>,
  searchQuery: string
) {
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [selectedDuring, setSelectedDuring] = useState(searchQuery);
  if (selectedDuring !== searchQuery) {
    setSelectedDuring(searchQuery);
    setSelectedKeys(new Set());
  }
  // Shift-click range anchor: the last item toggled or range-selected.
  const anchorRef = useRef<{ collectionId: string; itemId: string } | null>(null);
  const latest = useRef({ shown, collapsedFolders, selectedKeys });
  latest.current = { shown, collapsedFolders, selectedKeys };

  const clearSelection = useCallback(() => {
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  const selectRange = useCallback((collectionId: string, itemId: string) => {
    const anchor = anchorRef.current;
    const collection = latest.current.shown.find((c) => c.id === collectionId);
    const order = collection
      ? visibleItemIds(collection.items, latest.current.collapsedFolders)
      : [];
    const from = anchor?.collectionId === collectionId ? order.indexOf(anchor.itemId) : -1;
    const to = order.indexOf(itemId);
    if (from === -1 || to === -1) {
      // No anchor on screen in this collection: the clicked row becomes it.
      anchorRef.current = { collectionId, itemId };
      setSelectedKeys(new Set([selectionKey(collectionId, itemId)]));
      return;
    }
    const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    setSelectedKeys(new Set(range.map((id) => selectionKey(collectionId, id))));
  }, []);

  const toggleSelect = useCallback((collectionId: string, itemId: string) => {
    anchorRef.current = { collectionId, itemId };
    setSelectedKeys((prev) => {
      const key = selectionKey(collectionId, itemId);
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  /** The selected item ids of one collection, read at event time. */
  const selectedIn = useCallback((collectionId: string): string[] => {
    const prefix = selectionKey(collectionId, '');
    return [...latest.current.selectedKeys]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
  }, []);

  return { selectedKeys, clearSelection, selectRange, toggleSelect, selectedIn };
}
