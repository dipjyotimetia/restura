import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiLabProviderConfig } from '../../types';
import { type StreamJob, usePlaygroundStreams } from '../usePlaygroundStreams';

type Handlers = {
  onChunk: (ev: unknown) => void;
  onEnd: (reason: 'done' | 'cancelled' | 'error') => void;
};

const llm = vi.hoisted(() => ({
  handlers: new Map<string, Handlers>(),
  cancels: [] as string[],
  fail: new Map<string, unknown>(),
}));

vi.mock('../../lib/llmClient', () => ({
  streamLlm: vi.fn(async (spec: { model: string }, handlers: Handlers) => {
    const failure = llm.fail.get(spec.model);
    if (failure !== undefined) throw failure;
    llm.handlers.set(spec.model, handlers);
    return { cancel: () => llm.cancels.push(spec.model) };
  }),
}));

const cfg = { id: 'c', provider: 'openai', pricingKnown: true } as AiLabProviderConfig;
const job = (key: string): StreamJob => ({
  key,
  cfg,
  spec: { provider: 'openai', model: key, messages: [] } as unknown as StreamJob['spec'],
});
const handlersFor = (key: string): Handlers => {
  const h = llm.handlers.get(key);
  if (!h) throw new Error(`no stream for ${key}`);
  return h;
};

beforeEach(() => {
  vi.useFakeTimers();
  llm.handlers.clear();
  llm.cancels.length = 0;
  llm.fail.clear();
});
afterEach(() => vi.useRealTimers());

describe('usePlaygroundStreams', () => {
  it('buffers deltas, applies other events, and finalises each cell on end', async () => {
    const { result } = renderHook(() => usePlaygroundStreams());
    await act(() => result.current.start([job('a'), job('b')]));
    expect(result.current.activeCount).toBe(2);
    act(() => {
      handlersFor('a').onChunk({ type: 'delta', text: 'Hel' });
      handlersFor('a').onChunk({ type: 'delta', text: 'lo' });
      handlersFor('a').onChunk({ type: 'stop', reason: 'end' });
    });
    expect(result.current.cells.a?.text).toBe('');
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(result.current.cells.a).toMatchObject({ text: 'Hello', stopReason: 'end' });
    act(() => {
      handlersFor('b').onChunk({ type: 'delta', text: 'tail' });
      handlersFor('a').onEnd('done');
      handlersFor('b').onEnd('cancelled');
    });
    expect(result.current.cells.a?.status).toBe('done');
    expect(result.current.cells.b).toMatchObject({
      text: 'tail',
      status: 'error',
      error: 'Stopped before completion',
    });
    expect(result.current.activeCount).toBe(0);
  });

  it('shows a stream that failed to start as an error cell', async () => {
    llm.fail.set('a', 'busy');
    llm.fail.set('b', new Error('too many streams'));
    const { result } = renderHook(() => usePlaygroundStreams());
    await act(() => result.current.start([job('a'), job('b'), job('c')]));
    expect(result.current.cells.a).toMatchObject({ status: 'error', error: 'busy' });
    expect(result.current.cells.b).toMatchObject({ status: 'error', error: 'too many streams' });
    expect(result.current.activeCount).toBe(1);
  });

  it('stop cancels the run, keeps buffered text and ignores later events', async () => {
    const { result } = renderHook(() => usePlaygroundStreams());
    await act(() => result.current.start([job('a'), job('b')]));
    act(() => {
      handlersFor('a').onChunk({ type: 'delta', text: 'part' });
      handlersFor('b').onEnd('done');
    });
    act(() => result.current.stop());
    expect(llm.cancels).toEqual(['a', 'b']);
    expect(result.current.cells.a).toMatchObject({
      text: 'part',
      status: 'error',
      error: 'Stopped before completion',
    });
    expect(result.current.cells.b?.status).toBe('done');
    act(() => {
      handlersFor('a').onChunk({ type: 'delta', text: 'late' });
      handlersFor('a').onEnd('done');
      vi.advanceTimersByTime(100);
    });
    expect(result.current.cells.a?.text).toBe('part');
    expect(result.current.activeCount).toBe(0);
  });

  it('a newer run drops the older run and its failures', async () => {
    llm.fail.set('old', 'late failure');
    const { result, unmount } = renderHook(() => usePlaygroundStreams());
    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.start([job('old')]);
    });
    await act(() => result.current.start([job('new')]));
    await act(() => first);
    expect(result.current.cells).not.toHaveProperty('old');
    unmount();
    expect(llm.cancels).toContain('new');
  });

  it('ignores events it does not know and clears a pending flush on unmount', async () => {
    const { result, unmount } = renderHook(() => usePlaygroundStreams());
    await act(() => result.current.start([job('a')]));
    const before = result.current.cells;
    act(() => handlersFor('a').onChunk({ type: 'mystery' }));
    expect(result.current.cells).toBe(before);
    act(() => handlersFor('a').onChunk({ type: 'delta', text: 'x' }));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

