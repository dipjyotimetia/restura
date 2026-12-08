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

import { type ConsoleEntry, useConsoleStore } from '../useConsoleStore';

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

  it('persists every pinned entry plus the newest 50 unpinned, in order', () => {
    const entry = (i: number, pinned: boolean): ConsoleEntry => ({
      id: `e${i}`,
      timestamp: i,
      request: { method: 'GET', url: `https://x.test/${i}`, headers: {} },
      response: {
        id: `r${i}`,
        requestId: `q${i}`,
        status: 200,
        statusText: 'OK',
        headers: {},
        body: '',
        size: 0,
        time: 1,
        timestamp: i,
      },
      ...(pinned && { pinned: true }),
    });
    // Newest first: 60 unpinned, then 3 old pinned entries at the tail.
    const entries = [
      ...Array.from({ length: 60 }, (_, i) => entry(i, false)),
      entry(100, true),
      entry(101, true),
      entry(102, true),
    ];
    const partialize = useConsoleStore.persist.getOptions().partialize as (s: unknown) => {
      entries: ConsoleEntry[];
    };
    const persisted = partialize({ ...useConsoleStore.getState(), entries });
    const ids = persisted.entries.map((e) => e.id);
    expect(ids).toHaveLength(53);
    expect(ids.slice(0, 50)).toEqual(Array.from({ length: 50 }, (_, i) => `e${i}`));
    expect(ids.slice(50)).toEqual(['e100', 'e101', 'e102']);
  });
});
