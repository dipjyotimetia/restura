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
