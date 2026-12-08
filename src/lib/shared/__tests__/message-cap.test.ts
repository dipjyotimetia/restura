import { describe, expect, it, vi } from 'vitest';
import {
  appendToConnectionLog,
  capMessages,
  createConnectionListeners,
  droppedByCap,
} from '../message-cap';

describe('capMessages / droppedByCap', () => {
  it('appends under the cap and keeps the newest window at it', () => {
    expect(capMessages([1, 2], 3, 5)).toEqual([1, 2, 3]);
    expect(capMessages([1, 2, 3], 4, 3)).toEqual([2, 3, 4]);
    expect(droppedByCap(3, 2, 4)).toBe(1);
    expect(droppedByCap(1, 1, 4)).toBe(0);
  });
});

describe('appendToConnectionLog', () => {
  const log = (messages: number[], droppedCount?: number) => ({
    a: { name: 'a', messages, ...(droppedCount !== undefined ? { droppedCount } : {}) },
  });

  it('returns null for an unknown connection or an empty batch', () => {
    expect(appendToConnectionLog(log([1]), 'b', [2])).toBeNull();
    expect(appendToConnectionLog(log([1]), 'a', [] as number[])).toBeNull();
  });

  it('caps a single append and a batch, accumulating droppedCount', () => {
    const single = appendToConnectionLog(log([1, 2, 3], 4), 'a', [9], 3);
    expect(single?.a).toEqual({ name: 'a', messages: [2, 3, 9], droppedCount: 5 });
    const batch = appendToConnectionLog(log([1, 2]), 'a', [3, 4, 5], 3);
    expect(batch?.a).toEqual({ name: 'a', messages: [3, 4, 5], droppedCount: 2 });
  });
});

describe('createConnectionListeners', () => {
  it('notifies subscribers until they unsubscribe', () => {
    const registry = createConnectionListeners();
    const listener = vi.fn();
    const off = registry.subscribe(listener);
    registry.notify('c1');
    off();
    registry.notify('c2');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('c1');
  });
});
