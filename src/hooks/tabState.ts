import { useCallback } from 'react';
import { create } from 'zustand';
import { useRequestStore } from '@/store/useRequestStore';

type Update<T> = T | ((previous: T) => T);

export interface TabState<T> {
  /** The active tab's value; the initial one until that tab sets another. */
  value: T;
  /** Set the value of the tab this callback was created for. */
  set: (update: Update<T>) => void;
}

export interface TabStateStore<T> {
  use: (activeTabId: string | undefined) => TabState<T>;
  get: (tabId: string) => T;
  /** Set a named tab's value, for work that can settle after a tab switch. */
  setFor: (tabId: string | undefined, update: Update<T>) => void;
}

/**
 * State kept per request tab, for the session only. One builder instance serves
 * every tab of its protocol and is unmounted while a tab of another protocol is
 * shown, so component state (a live log, a send option, a validation error)
 * would show up in the other tabs and be lost on the way back. Values of closed
 * tabs are dropped on the next write. Call this once, at module level.
 */
export function createTabState<T>(initial: T): TabStateStore<T> {
  const useStore = create<{ byTab: ReadonlyMap<string, T> }>(() => ({ byTab: new Map() }));
  const valueIn = (byTab: ReadonlyMap<string, T>, tabId: string | undefined): T =>
    tabId !== undefined && byTab.has(tabId) ? (byTab.get(tabId) as T) : initial;

  const setFor = (tabId: string | undefined, update: Update<T>): void => {
    if (!tabId) return;
    const { byTab } = useStore.getState();
    const before = valueIn(byTab, tabId);
    const after = typeof update === 'function' ? (update as (p: T) => T)(before) : update;
    if (Object.is(before, after)) return;
    const open = new Set(useRequestStore.getState().tabs.map((tab) => tab.id));
    const next = new Map([...byTab].filter(([id]) => open.has(id)));
    useStore.setState({ byTab: next.set(tabId, after) });
  };

  return {
    use: (activeTabId) => ({
      value: useStore((state) => valueIn(state.byTab, activeTabId)),
      set: useCallback((update) => setFor(activeTabId, update), [activeTabId]),
    }),
    get: (tabId) => valueIn(useStore.getState().byTab, tabId),
    setFor,
  };
}
