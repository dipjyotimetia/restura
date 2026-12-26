import { useUrlChoice, writeUrlChoice } from '@/hooks/useUrlChoice';

export const CONSOLE_TABS = ['network', 'messages', 'streams', 'disk', 'scripts'] as const;
export type ConsoleTabId = (typeof CONSOLE_TABS)[number];

const KEY = 'console';
const FIRST: ConsoleTabId = 'network';

/** The console's open tab, kept in the URL. */
export const useConsoleTab = () => useUrlChoice<ConsoleTabId>(KEY, CONSOLE_TABS, FIRST);

/** Picks a tab from outside the console. */
export const showConsoleTab = (tab: ConsoleTabId): void =>
  writeUrlChoice(KEY, tab === FIRST ? null : tab);
