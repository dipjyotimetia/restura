import { useCallback, useState } from 'react';
import { useRequestStore } from '@/store/useRequestStore';

type Update<T> = T | ((previous: T) => T);

export interface TabState<T> {
  /** The active tab's value; `initial` until that tab sets one. */
  value: T;
  /** Set the value of the tab this callback was created for. */
  set: (update: Update<T>) => void;
  /** Set a named tab's value, for work that can settle after a tab switch. */
  setFor: (tabId: string | undefined, update: Update<T>) => void;
}

/**
 * `useState` kept per request tab. One builder instance serves every tab of its
 * protocol, so plain component state (a validation error, a live log, a send
 * option) would show up in, and act on, the other tabs. Values of closed tabs
 * are dropped on the next write. `initial` must be a constant.
 */
export function useTabState<T>(activeTabId: string | undefined, initial: T): TabState<T> {
  const [byTab, setByTab] = useState<ReadonlyMap<string, T>>(() => new Map());
  const setFor = useCallback(
    (tabId: string | undefined, update: Update<T>) => {
      if (!tabId) return;
      setByTab((previous) => {
        const before = previous.has(tabId) ? (previous.get(tabId) as T) : initial;
        const after = typeof update === 'function' ? (update as (p: T) => T)(before) : update;
        if (Object.is(before, after)) return previous;
        const open = new Set(useRequestStore.getState().tabs.map((tab) => tab.id));
        const next = new Map([...previous].filter(([id]) => open.has(id)));
        return next.set(tabId, after);
      });
    },
    [initial]
  );
  const set = useCallback(
    (update: Update<T>) => setFor(activeTabId, update),
    [activeTabId, setFor]
  );
  const value =
    activeTabId !== undefined && byTab.has(activeTabId) ? (byTab.get(activeTabId) as T) : initial;
  return { value, set, setFor };
}
