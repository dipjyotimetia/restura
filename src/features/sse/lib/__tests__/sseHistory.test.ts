import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const addHistoryItem = vi.hoisted(() => vi.fn());
vi.mock('@/store/useHistoryStore', () => ({
  useHistoryStore: { getState: () => ({ addHistoryItem }) },
}));

import type { SseRequest } from '@/types';
import { useSseStore } from '../../store/useSseStore';
import {
  cancelSseHistory,
  isSseHistorySubscribedForTests,
  queueSseHistory,
  resetSseHistoryForTests,
} from '../sseHistory';

const request = { id: 'r', type: 'sse', url: 'https://x' } as unknown as SseRequest;

describe('sseHistory store subscription', () => {
  beforeEach(() => {
    addHistoryItem.mockReset();
    resetSseHistoryForTests();
  });
  afterEach(() => resetSseHistoryForTests());

  it('records on connect and releases the subscription once the queue drains', () => {
    const id = useSseStore.getState().createConnection();
    queueSseHistory(id, request, 'https://x');
    expect(isSseHistorySubscribedForTests()).toBe(true);

    useSseStore.getState().updateConnectionStatus(id, 'connected');
    expect(addHistoryItem).toHaveBeenCalledTimes(1);
    expect(isSseHistorySubscribedForTests()).toBe(false);

    // Later store updates no longer re-run the flush, and a new queue re-subscribes.
    const other = useSseStore.getState().createConnection();
    queueSseHistory(other, request, 'https://x');
    expect(isSseHistorySubscribedForTests()).toBe(true);
  });

  it('releases the subscription when the last pending entry is cancelled or its connection removed', () => {
    const a = useSseStore.getState().createConnection();
    const b = useSseStore.getState().createConnection();
    queueSseHistory(a, request, 'https://x');
    queueSseHistory(b, request, 'https://x');
    cancelSseHistory(a);
    expect(isSseHistorySubscribedForTests()).toBe(true);
    useSseStore.getState().removeConnection(b);
    expect(isSseHistorySubscribedForTests()).toBe(false);
    expect(addHistoryItem).not.toHaveBeenCalled();
  });
});
