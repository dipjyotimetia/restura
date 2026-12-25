import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { lazyComponent, whenIdle } from '../lazyComponent';

describe('lazyComponent preload', () => {
  it('fetches the chunk ahead, and a failed one only costs the later load', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ default: () => <p>dialog</p> });
    const Dialog = lazyComponent(load);
    Dialog.preload();
    expect(load).toHaveBeenCalledOnce();
    render(<Dialog />);
    expect(await screen.findByText('dialog')).toBeInTheDocument();
  });
});

describe('whenIdle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uses the browser’s idle time and can be cancelled', () => {
    const [request, cancel] = [vi.fn(() => 7), vi.fn()];
    vi.stubGlobal('requestIdleCallback', request);
    vi.stubGlobal('cancelIdleCallback', cancel);
    const task = vi.fn();
    whenIdle(task)();
    expect(request).toHaveBeenCalledWith(task, { timeout: 1000 });
    expect(cancel).toHaveBeenCalledWith(7);
  });

  it('waits a moment where there is none (Safari)', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    const [run, dropped] = [vi.fn(), vi.fn()];
    whenIdle(run);
    whenIdle(dropped)();
    vi.advanceTimersByTime(200);
    expect(run).toHaveBeenCalledOnce();
    expect(dropped).not.toHaveBeenCalled();
  });
});
