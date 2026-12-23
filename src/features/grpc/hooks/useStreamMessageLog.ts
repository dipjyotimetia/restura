import {
  appendRetained,
  emptyRetained,
  type RetainedMessages,
  retainedFrom,
} from '@shared/protocol/stream-retention';
import { useMemo } from 'react';
import { useTabState } from '@/hooks/useTabState';

export interface StreamMessageLog {
  /** The active tab's retained messages (newest last). */
  messages: string[];
  /** Messages evicted or skipped (oversized) to keep the window bounded. */
  dropped: number;
  /** Original 1-based stream position of each retained message. */
  positions: number[];
  append: (tabId: string, text: string) => void;
  reset: (tabId: string) => void;
  /** Replace the window with a finished response's (already bounded) messages. */
  replace: (tabId: string, messages: string[] | undefined, dropped?: number) => void;
}

const EMPTY: RetainedMessages<string> = emptyRetained();

/** Bounded live message list for the builder's Stream tab, kept per request tab. */
export function useStreamMessageLog(activeTabId: string | undefined): StreamMessageLog {
  const { value: log, setFor } = useTabState(activeTabId, EMPTY);
  const actions = useMemo(
    () => ({
      append: (tabId: string, text: string) =>
        setFor(tabId, (previous) => appendRetained(previous, text)),
      reset: (tabId: string) => setFor(tabId, EMPTY),
      replace: (tabId: string, messages: string[] | undefined, dropped = 0) =>
        setFor(tabId, retainedFrom(messages, dropped)),
    }),
    [setFor]
  );
  const positions = log.seqs ?? log.items.map((_, i) => log.dropped + i + 1);
  return { messages: log.items, dropped: log.dropped, positions, ...actions };
}
