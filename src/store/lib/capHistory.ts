import type { HistoryItem } from '@/types';

/** Used when settings hold no value (state saved before the setting existed). */
const DEFAULT_MAX_HISTORY_ITEMS = 100;

/** Evict the oldest entries over the cap, but never a favorite. `history` is newest first. */
export function capHistory(
  history: readonly HistoryItem[],
  favorites: readonly string[],
  maxItems: number | undefined
): { history: HistoryItem[]; favorites: string[] } {
  const cap = Math.max(1, maxItems ?? DEFAULT_MAX_HISTORY_ITEMS);
  const keep = new Set(favorites);
  const kept = history.filter((item, index) => index < cap || keep.has(item.id));
  const ids = new Set(kept.map((item) => item.id));
  return { history: kept, favorites: favorites.filter((id) => ids.has(id)) };
}
