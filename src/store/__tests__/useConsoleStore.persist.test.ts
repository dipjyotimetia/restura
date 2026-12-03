import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { setItem, getItem } = vi.hoisted(() => ({
  setItem: vi.fn(async () => undefined),
  getItem: vi.fn(async () => null),
}));

vi.mock('@/lib/shared/dexie-storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shared/dexie-storage')>();
  return {
    ...actual,
    dexieStorageAdapters: new Proxy(actual.dexieStorageAdapters, {
      get: (target, key) =>
        key === 'console'
          ? () => ({ getItem, setItem, removeItem: vi.fn(async () => undefined) })
          : Reflect.get(target, key),
    }),
  };
});

import { useConsoleStore } from '../useConsoleStore';

describe('useConsoleStore persistence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setItem.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces 100 streamed frames into at most one storage write', async () => {
    const { addFrame } = useConsoleStore.getState();
    for (let i = 0; i < 100; i++) {
      addFrame({
        timestamp: i,
        protocol: 'websocket',
        direction: 'in',
        payload: `frame-${i}`,
      });
    }
    await vi.advanceTimersByTimeAsync(5000);
    expect(setItem.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('drops invalid persisted entries through merge without mutating the input', () => {
    const merge = useConsoleStore.persist.getOptions().merge as (
      persisted: unknown,
      current: unknown
    ) => { entries: unknown[] };
    const persisted = { entries: [{ bogus: true }], selectedEntryId: 'x' };
    const result = merge(persisted, useConsoleStore.getState());
    expect(result.entries).toEqual([]);
    expect(persisted.entries).toHaveLength(1);
  });
});
