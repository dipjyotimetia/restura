import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bufferReceivedMessage,
  flushReceivedMessages,
  useWebSocketStore,
} from '@/features/websocket/store/useWebSocketStore';

describe('WebSocket inbound coalescing (T-8)', () => {
  let id: string;
  const messages = () => useWebSocketStore.getState().connections[id]!.messages;

  beforeEach(() => {
    vi.useFakeTimers();
    id = useWebSocketStore.getState().createConnection('ws://example.test');
  });

  afterEach(() => {
    vi.useRealTimers();
    useWebSocketStore.getState().removeConnection(id);
  });

  it('batches received frames into one flush on the timer', () => {
    const spy = vi.spyOn(useWebSocketStore.getState(), 'addMessages');
    for (let i = 0; i < 5; i++) {
      bufferReceivedMessage(id, { type: 'received', content: String(i) });
    }
    expect(messages()).toHaveLength(0);

    vi.advanceTimersByTime(150);

    expect(messages().map((m) => m.content)).toEqual(['0', '1', '2', '3', '4']);
    spy.mockRestore();
  });

  it('stamps each frame when it arrives, not when the batch lands', () => {
    const start = Date.now();
    for (let i = 0; i < 3; i++) {
      bufferReceivedMessage(id, { type: 'received', content: String(i) });
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(150);

    expect(messages().map((m) => m.timestamp - start)).toEqual([0, 20, 40]);
  });

  it('keeps counting sent and received frames the log cap has dropped', () => {
    const store = useWebSocketStore.getState();
    store.addMessage(id, 'sent', 'hi');
    store.addMessages(
      id,
      Array.from({ length: 8000 }, () => ({ type: 'received' as const, content: 'x' }))
    );
    const conn = useWebSocketStore.getState().connections[id]!;
    expect(conn.messages).toHaveLength(1000);
    expect(conn.droppedCount).toBe(7001);
    expect(conn.evicted).toEqual({ sent: 1, received: 7000 });

    store.clearMessages(id);
    expect(useWebSocketStore.getState().connections[id]!.evicted).toBeUndefined();
  });

  it('lands buffered frames before a later system/sent message', () => {
    bufferReceivedMessage(id, { type: 'received', content: 'first' });
    useWebSocketStore.getState().addMessage(id, 'system', 'closed');
    expect(messages().map((m) => m.content)).toEqual(['first', 'closed']);
  });

  it('delivers on explicit flush and drops frames when the log is cleared', () => {
    bufferReceivedMessage(id, { type: 'received', content: 'a' });
    flushReceivedMessages(id);
    expect(messages()).toHaveLength(1);

    bufferReceivedMessage(id, { type: 'received', content: 'b' });
    useWebSocketStore.getState().clearMessages(id);
    vi.advanceTimersByTime(150);
    expect(messages()).toHaveLength(0);
  });
});
