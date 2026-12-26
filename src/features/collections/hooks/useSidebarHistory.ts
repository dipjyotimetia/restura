import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useHistoryStore } from '@/store/useHistoryStore';
import {
  type HistoryFilter,
  historyItemMatches,
  historyItemMatchesFilter,
  presentHistoryFilters,
} from '../lib/sidebarSearch';

/**
 * History-tab data for the sidebar: the filtered list, the filters that would
 * show something, and the delete / clear actions.
 */
export function useSidebarHistory(
  searchQuery: string,
  filter: HistoryFilter,
  visibleHistoryCount: number
) {
  const visibleHistory = useHistoryStore(
    useShallow((state) => state.history.slice(0, visibleHistoryCount))
  );
  // While searching or filtering, look through the whole history rather than
  // only the loaded page (otherwise older entries are unfindable).
  const allHistory = useHistoryStore((state) => state.history);
  const filteredHistory = useMemo(() => {
    let filtered = searchQuery || filter !== 'all' ? allHistory : visibleHistory;
    if (searchQuery) filtered = filtered.filter((item) => historyItemMatches(item, searchQuery));
    return filtered.filter((item) => historyItemMatchesFilter(item, filter));
  }, [allHistory, visibleHistory, searchQuery, filter]);

  const presentFilters = useMemo(() => presentHistoryFilters(allHistory), [allHistory]);
  const removeHistoryItem = useHistoryStore((state) => state.removeHistoryItem);
  const clearHistory = useHistoryStore((state) => state.clearHistory);

  return { filteredHistory, presentFilters, removeHistoryItem, clearHistory };
}
