import { readUrlChoice, useRawUrlChoice, writeUrlChoice } from '@/hooks/useUrlChoice';
import { useConsoleStore } from '@/store/useConsoleStore';

export const CONSOLE_TABS = ['network', 'messages', 'streams', 'disk', 'scripts'] as const;
export type ConsoleTabId = (typeof CONSOLE_TABS)[number];

/**
 * The console is open exactly while the URL has this key, and its value is the
 * open tab: `#/?console=streams`. The store only remembers whether it was open,
 * for a start without the key; `ConsoleDrawer` then opens it and adds the key.
 */
const KEY = 'console';

const toTab = (value: string | null): ConsoleTabId =>
  CONSOLE_TABS.find((tab) => tab === value) ?? 'network';

/** The tab to come back to when the console is opened again. */
let lastTab: ConsoleTabId = 'network';

export const useConsoleOpen = (): boolean => useRawUrlChoice(KEY) !== null;

const setConsoleTab = (tab: ConsoleTabId): void => writeUrlChoice(KEY, tab);

/** The console's open tab and a way to change it. */
export const useConsoleTab = (): [ConsoleTabId, (tab: ConsoleTabId) => void] => [
  toTab(useRawUrlChoice(KEY)),
  setConsoleTab,
];

export function openConsole(tab: ConsoleTabId = lastTab): void {
  useConsoleStore.getState().setExpanded(true);
  writeUrlChoice(KEY, tab);
}

export function closeConsole(): void {
  lastTab = toTab(readUrlChoice(KEY));
  useConsoleStore.getState().setExpanded(false);
  writeUrlChoice(KEY, null);
}

export function toggleConsole(): void {
  if (readUrlChoice(KEY) === null) openConsole();
  else closeConsole();
}
