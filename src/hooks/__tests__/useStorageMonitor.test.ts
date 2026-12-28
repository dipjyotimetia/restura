import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  stats: vi.fn(),
}));

vi.mock('@/lib/shared/dexie-storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/dexie-storage')>()),
  getDexieStorageStats: mocks.stats,
}));

import { useStorageMonitor } from '../useStorageMonitor';

const MB = 1024 * 1024;
const originalStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');

function setQuota(quota: number | undefined) {
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { estimate: async () => ({ quota }) },
  });
}

/** Stats for a usage percentage of the (mocked) 100 MB default/quota. */
function usage(percent: number) {
  mocks.stats.mockResolvedValue({
    estimatedSize: (percent / 100) * 100 * MB,
    totalRecords: 7,
    tables: {},
    formattedSize: '',
  });
}

beforeEach(() => {
  mocks.stats.mockReset();
  setQuota(100 * MB);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (originalStorage) Object.defineProperty(navigator, 'storage', originalStorage);
  else Reflect.deleteProperty(navigator, 'storage');
});

describe('useStorageMonitor', () => {
  it('reports ok usage', async () => {
    usage(10);
    const { result } = renderHook(() => useStorageMonitor());
    await waitFor(() => expect(result.current.status.totalRecords).toBe(7));
    expect(result.current.status.level).toBe('ok');
    expect(result.current.status.message).toBeUndefined();
    expect(result.current.status.used).toBe(10 * MB);
    expect(result.current.status.available).toBe(100 * MB);
  });

  it('flags a warning level', async () => {
    usage(75);
    const { result } = renderHook(() => useStorageMonitor());
    await waitFor(() => expect(result.current.status.level).toBe('warning'));
    expect(result.current.status.message).toMatch(/high \(75\.0%\)/);
  });

  it('flags a critical level, honouring custom thresholds', async () => {
    usage(50);
    const { result } = renderHook(() =>
      useStorageMonitor({ warningThreshold: 20, criticalThreshold: 40 })
    );
    await waitFor(() => expect(result.current.status.level).toBe('critical'));
    expect(result.current.status.message).toMatch(/almost full/);
  });

  it('uses the 100 MB default when the browser exposes no storage estimate', async () => {
    Reflect.deleteProperty(navigator, 'storage');
    usage(10);
    const { result } = renderHook(() => useStorageMonitor());
    await waitFor(() => expect(result.current.status.available).toBe(100 * MB));
  });

  it('uses the default when the estimate has no quota', async () => {
    setQuota(undefined);
    usage(10);
    const { result } = renderHook(() => useStorageMonitor());
    await waitFor(() => expect(result.current.status.available).toBe(100 * MB));
  });

  it('swallows a failing storage check', async () => {
    mocks.stats.mockRejectedValue(new Error('idb'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result } = renderHook(() => useStorageMonitor());
    await waitFor(() => expect(err).toHaveBeenCalled());
    expect(result.current.status.level).toBe('ok');
    const manual = await act(() => result.current.checkStorage());
    expect(manual).toMatchObject({ used: 0, level: 'ok' });
  });

  it('polls on the interval and stops on unmount', async () => {
    vi.useFakeTimers();
    usage(10);
    const { unmount } = renderHook(() => useStorageMonitor({ pollInterval: 1000 }));
    await vi.advanceTimersByTimeAsync(0);
    const initial = mocks.stats.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.stats.mock.calls.length).toBe(initial + 2);
    unmount();
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.stats.mock.calls.length).toBe(initial + 2);
  });
});
