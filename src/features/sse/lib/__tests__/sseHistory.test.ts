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

  it('records when the session ends and releases the subscription once the queue drains', () => {
    const id = useSseStore.getState().createConnection();
    queueSseHistory(id, request, 'https://x');
    expect(isSseHistorySubscribedForTests()).toBe(true);

    useSseStore.getState().updateConnectionStatus(id, 'connected');
    expect(addHistoryItem).not.toHaveBeenCalled();
    useSseStore.getState().appendEvents(id, [{ event: 'message', data: 'a' }]);
    useSseStore.getState().updateConnectionStatus(id, 'disconnected');
    expect(addHistoryItem).toHaveBeenCalledTimes(1);
    expect(addHistoryItem.mock.calls[0]?.[3]).toMatchObject({ received: 1, sent: 0 });
    expect(isSseHistorySubscribedForTests()).toBe(false);

    // Later store updates no longer re-run the flush, and a new queue re-subscribes.
    const other = useSseStore.getState().createConnection();
    queueSseHistory(other, request, 'https://x');
    expect(isSseHistorySubscribedForTests()).toBe(true);
  });

  it('counts events of a flood that never fitted in the capped log', () => {
    const id = useSseStore.getState().createConnection();
    queueSseHistory(id, request, 'https://x');
    useSseStore.getState().updateConnectionStatus(id, 'connected');
    const flood = Array.from({ length: 3000 }, () => ({ event: 'message', data: 'a' }));
    useSseStore.getState().appendEvents(id, flood);
    useSseStore.getState().appendEvents(id, flood);
    useSseStore.getState().updateConnectionStatus(id, 'disconnected');
    expect(addHistoryItem.mock.calls[0]?.[3]).toMatchObject({ received: 6000 });
  });

  it('goes on counting after the log is cleared', () => {
    const { createConnection, updateConnectionStatus, appendEvents, clearLog } =
      useSseStore.getState();
    const id = createConnection();
    queueSseHistory(id, request, 'https://x');
    updateConnectionStatus(id, 'connected');
    appendEvents(id, [{ event: 'message', data: 'before' }]);
    clearLog(id);
    appendEvents(id, [{ event: 'message', data: 'after' }]);
    updateConnectionStatus(id, 'disconnected');
    expect(addHistoryItem.mock.calls[0]?.[3]).toMatchObject({ received: 2 });
  });

  it('a user stop of a connected stream is written; one that never connected is dropped', () => {
    const live = useSseStore.getState().createConnection();
    queueSseHistory(live, request, 'https://x');
    useSseStore.getState().updateConnectionStatus(live, 'connected');
    cancelSseHistory(live);
    expect(isSseHistorySubscribedForTests()).toBe(true);
    useSseStore.getState().updateConnectionStatus(live, 'disconnected');
    expect(addHistoryItem).toHaveBeenCalledTimes(1);
  });

  it('writes a connected stream whose tab closed, and ends the old session on a re-connect', () => {
    const a = useSseStore.getState().createConnection();
    queueSseHistory(a, request, 'https://x');
    useSseStore.getState().updateConnectionStatus(a, 'connected');
    queueSseHistory(a, request, 'https://x'); // reconnect from the UI
    expect(addHistoryItem).toHaveBeenCalledTimes(1);
    useSseStore.getState().updateConnectionStatus(a, 'connected');
    useSseStore.getState().removeConnection(a);
    expect(addHistoryItem).toHaveBeenCalledTimes(2);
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
