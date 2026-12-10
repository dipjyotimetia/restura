import type { RequestTab } from '@shared/types/request';

/**
 * Pinned-tab rules for the request tab strip. Pure helpers so the store stays
 * small and the rules are testable on their own:
 * - pinned tabs always sit at the front, in their own relative order;
 * - bulk closes ("others", "all", "to the right") leave pinned tabs open.
 * A single explicit close still closes a pinned tab.
 */

/** Stable partition: pinned tabs first, each group keeps its order. */
export function pinnedFirst(tabs: readonly RequestTab[]): RequestTab[] {
  const pinned = tabs.filter((t) => t.pinned);
  if (pinned.length === 0) return tabs as RequestTab[];
  return [...pinned, ...tabs.filter((t) => !t.pinned)];
}

/** Flip a tab's pin and move it into its group. Returns null when `id` is unknown. */
export function togglePinned(tabs: readonly RequestTab[], id: string): RequestTab[] | null {
  if (!tabs.some((t) => t.id === id)) return null;
  const toggled = tabs.map((t) => {
    if (t.id !== id) return t;
    if (t.pinned) {
      const { pinned: _pinned, ...rest } = t;
      return rest as RequestTab;
    }
    return { ...t, pinned: true };
  });
  // The tab lands on the pinned/unpinned boundary: last pinned when pinning,
  // first unpinned when unpinning, so it moves as little as possible.
  const target = toggled.find((t) => t.id === id) as RequestTab;
  const others = toggled.filter((t) => t.id !== id);
  return [...others.filter((t) => t.pinned), target, ...others.filter((t) => !t.pinned)];
}

/** Split for a bulk close: which tabs stay and which go. */
export interface BulkCloseSplit {
  kept: RequestTab[];
  removed: RequestTab[];
}

/** "Close others": keep `id` and every pinned tab. */
export function splitCloseOthers(tabs: readonly RequestTab[], id: string): BulkCloseSplit {
  return {
    kept: tabs.filter((t) => t.id === id || t.pinned),
    removed: tabs.filter((t) => t.id !== id && !t.pinned),
  };
}

/** "Close all": keep only pinned tabs. */
export function splitCloseAll(tabs: readonly RequestTab[]): BulkCloseSplit {
  return {
    kept: tabs.filter((t) => t.pinned),
    removed: tabs.filter((t) => !t.pinned),
  };
}

/** "Close to the right": drop unpinned tabs after `idx`. */
export function splitCloseToRight(tabs: readonly RequestTab[], idx: number): BulkCloseSplit {
  return {
    kept: tabs.filter((t, i) => i <= idx || t.pinned),
    removed: tabs.filter((t, i) => i > idx && !t.pinned),
  };
}

/** Active tab after a bulk close: keep it if it survived, else `fallback`, else the first kept tab. */
export function nextActiveAfter(
  kept: readonly RequestTab[],
  activeTabId: string | null,
  fallback?: string
): string | null {
  if (activeTabId && kept.some((t) => t.id === activeTabId)) return activeTabId;
  if (fallback && kept.some((t) => t.id === fallback)) return fallback;
  return kept[0]?.id ?? null;
}
