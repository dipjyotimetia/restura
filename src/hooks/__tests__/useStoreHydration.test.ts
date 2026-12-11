import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A persisted-store double whose hydration the test finishes by hand. */
function fakePersistedStore() {
  let hydrated = false;
  const listeners = new Set<() => void>();
  const persist = {
    hasHydrated: () => hydrated,
    onFinishHydration: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    rehydrate: vi.fn(),
  };
  return {
    store: Object.assign(vi.fn(), { persist }),
    persist,
    listenerCount: () => listeners.size,
    finish() {
      hydrated = true;
      for (const listener of [...listeners]) listener();
    },
    reset() {
      hydrated = false;
      listeners.clear();
      persist.onFinishHydration.mockClear();
      persist.rehydrate.mockClear();
    },
  };
}

const fakes = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof fakePersistedStore>>);

vi.mock('@/store/useRequestStore', () => {
  fakes.request = fakePersistedStore();
  return { useRequestStore: fakes.request.store };
});
vi.mock('@/store/useEnvironmentStore', () => {
  fakes.environment = fakePersistedStore();
  return { useEnvironmentStore: fakes.environment.store };
});
vi.mock('@/store/useSettingsStore', () => {
  fakes.settings = fakePersistedStore();
  return { useSettingsStore: fakes.settings.store };
});
vi.mock('@/store/useCollectionStore', () => {
  fakes.collection = fakePersistedStore();
  return { useCollectionStore: fakes.collection.store };
});
vi.mock('@/store/useHistoryStore', () => {
  fakes.history = fakePersistedStore();
  return { useHistoryStore: fakes.history.store };
});

const toastWarning = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { warning: toastWarning } }));

import { LATE_HYDRATION_NOTICE, useStoreHydration } from '../useStoreHydration';

const all = () => Object.values(fakes);

beforeEach(() => {
  for (const fake of all()) fake.reset();
  toastWarning.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useStoreHydration', () => {
  it('reports hydration only after every store finishes, without re-reading any', () => {
    const { result } = renderHook(() => useStoreHydration());
    expect(result.current).toBe(false);

    const stores = all();
    act(() => {
      for (const fake of stores.slice(0, -1)) fake.finish();
    });
    expect(result.current).toBe(false);

    act(() => stores.at(-1)?.finish());
    expect(result.current).toBe(true);
    // Observe only: a second rehydrate() would overwrite edits made meanwhile.
    expect(stores.every((fake) => fake.persist.rehydrate.mock.calls.length === 0)).toBe(true);
  });

  it('is hydrated at once when every store already finished', () => {
    for (const fake of all()) fake.finish();
    const { result } = renderHook(() => useStoreHydration());
    expect(result.current).toBe(true);
  });

  it('unsubscribes on unmount', () => {
    const { unmount } = renderHook(() => useStoreHydration(), { reactStrictMode: true });
    expect(all().every((fake) => fake.listenerCount() === 1)).toBe(true);
    unmount();
    expect(all().every((fake) => fake.listenerCount() === 0)).toBe(true);
  });

  it('stops gating after the timeout when a store never finishes', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useStoreHydration());
    act(() => {
      for (const fake of all().slice(1)) fake.finish();
    });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current).toBe(true);
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it('tells the user when a store hydrates after the timeout opened the workspace', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderHook(() => useStoreHydration());
    act(() => {
      for (const fake of all().slice(1)) fake.finish();
      vi.advanceTimersByTime(10_000);
    });
    act(() => all()[0]?.finish());
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastWarning).toHaveBeenCalledWith(LATE_HYDRATION_NOTICE, expect.anything());
    warn.mockRestore();
  });
});
