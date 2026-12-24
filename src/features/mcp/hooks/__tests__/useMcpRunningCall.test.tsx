import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useMcpRunningCall } from '../useMcpRunningCall';

/** A call that ends when `finish` is called, with the signal it was given. */
function pending() {
  let finish = () => {};
  const state: { signal?: AbortSignal } = {};
  const call = (signal: AbortSignal) => {
    state.signal = signal;
    return new Promise<void>((resolve) => (finish = resolve));
  };
  return { call, state, finish: () => finish() };
}

describe('useMcpRunningCall', () => {
  it('keeps a newer call running when an older one ends', async () => {
    const { result } = renderHook(() => useMcpRunningCall('tab'));
    const [old, latest] = [pending(), pending()];
    act(() => void result.current.run('first', old.call));
    act(() => void result.current.run('second', latest.call));
    await act(async () => old.finish());
    expect(result.current.name).toBe('second');
    act(() => result.current.cancel());
    expect(latest.state.signal?.aborted).toBe(true);
    await act(async () => latest.finish());
    expect(result.current.name).toBeNull();
    act(() => result.current.cancel());
  });

  it('drops the call when another tab is shown', () => {
    const { result, rerender } = renderHook(({ tab }) => useMcpRunningCall(tab), {
      initialProps: { tab: 'a' },
    });
    const running = pending();
    act(() => void result.current.run('tool', running.call));
    rerender({ tab: 'b' });
    expect(running.state.signal?.aborted).toBe(true);
    expect(result.current.name).toBeNull();
  });
});
