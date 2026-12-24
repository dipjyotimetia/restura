import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bufferSseEvent, flushSseEvents, useSseStore } from '@/features/sse/store/useSseStore';

describe('SSE inbound coalescing (T-8)', () => {
  let id: string;
  const log = () => useSseStore.getState().connections[id]!.log;

  beforeEach(() => {
    vi.useFakeTimers();
    id = useSseStore.getState().createConnection();
  });

  afterEach(() => {
    vi.useRealTimers();
    useSseStore.getState().removeConnection(id);
  });

  it('batches events into one store update on the timer and keeps arrival order', () => {
    for (let i = 0; i < 4; i++) bufferSseEvent(id, { event: 'tick', data: String(i) });
    expect(log()).toHaveLength(0);

    vi.advanceTimersByTime(150);

    expect(log().map((e) => (e.kind === 'event' ? e.data : ''))).toEqual(['0', '1', '2', '3']);
    expect(useSseStore.getState().summaries[id]).toBeDefined();
  });

  it('stamps each event when it arrives, not when the batch lands', () => {
    const start = Date.now();
    for (let i = 0; i < 3; i++) {
      bufferSseEvent(id, { event: 'tick', data: String(i) });
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(150);

    expect(log().map((e) => e.timestamp - start)).toEqual([0, 20, 40]);
    expect(useSseStore.getState().summaries[id]).toMatchObject({ gapCount: 2, gapTotalMs: 40 });
  });

  it('lands buffered events before a later system message', () => {
    bufferSseEvent(id, { event: 'tick', data: 'a' });
    useSseStore.getState().appendSystem(id, 'Stream ended');
    expect(log().map((e) => e.kind)).toEqual(['event', 'system']);
  });

  it('records lastEventId from the batch and honours explicit flush and clear', () => {
    bufferSseEvent(id, { event: 'tick', data: 'a', lastEventId: '7' });
    flushSseEvents(id);
    expect(useSseStore.getState().connections[id]!.lastEventId).toBe('7');

    bufferSseEvent(id, { event: 'tick', data: 'b' });
    useSseStore.getState().clearLog(id);
    vi.advanceTimersByTime(150);
    expect(log()).toHaveLength(0);
  });
});
