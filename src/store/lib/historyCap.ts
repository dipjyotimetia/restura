import type { HistoryItem } from '@/types';
import { useHistoryStore } from '../useHistoryStore';
import { useSettingsStore } from '../useSettingsStore';
import { capHistory } from './capHistory';

/**
 * The setting changes while a number is typed ("50" on the way to "500"), and
 * dropped entries do not come back: wait until it has stayed put.
 */
const SETTLE_MS = 5_000;

/** Drop the entries over a lowered "Max history items" without waiting for the next send. */
export function trimHistoryWhenCapIsLowered(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const trim = () => {
    const { history, favorites } = useHistoryStore.getState();
    const cap = useSettingsStore.getState().settings.maxHistoryItems;
    const capped: { history: HistoryItem[]; favorites: string[] } = capHistory(
      history,
      favorites,
      cap
    );
    if (capped.history.length < history.length) useHistoryStore.setState(capped);
  };
  const stop = useSettingsStore.subscribe(({ settings }, previous) => {
    if (settings.maxHistoryItems === previous.settings.maxHistoryItems) return;
    clearTimeout(timer);
    timer = setTimeout(trim, SETTLE_MS);
  });
  return () => {
    stop();
    clearTimeout(timer);
  };
}
