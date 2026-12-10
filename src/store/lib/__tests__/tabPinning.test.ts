import type { RequestTab } from '@shared/types/request';
import { describe, expect, it } from 'vitest';
import {
  nextActiveAfter,
  pinnedFirst,
  splitCloseAll,
  splitCloseOthers,
  splitCloseToRight,
  togglePinned,
} from '../tabPinning';

const tab = (id: string, pinned = false): RequestTab =>
  ({ id, isDirty: false, request: { id: `r-${id}` }, ...(pinned ? { pinned } : {}) }) as RequestTab;
const ids = (tabs: readonly RequestTab[] | null) => tabs?.map((t) => t.id);

describe('tabPinning', () => {
  it('pinnedFirst keeps relative order inside each group', () => {
    expect(ids(pinnedFirst([tab('a'), tab('b', true), tab('c'), tab('d', true)]))).toEqual([
      'b',
      'd',
      'a',
      'c',
    ]);
  });

  it('togglePinned pins to the end of the pinned group and unpins to the head of the rest', () => {
    const tabs = [tab('a', true), tab('b'), tab('c')];
    const pinned = togglePinned(tabs, 'c');
    expect(ids(pinned)).toEqual(['a', 'c', 'b']);
    expect(pinned?.[1]?.pinned).toBe(true);
    const unpinned = togglePinned(pinned as RequestTab[], 'a');
    expect(ids(unpinned)).toEqual(['c', 'a', 'b']);
    expect(unpinned?.[1]).not.toHaveProperty('pinned');
    expect(togglePinned(tabs, 'missing')).toBeNull();
  });

  it('bulk closes leave pinned tabs open', () => {
    const tabs = [tab('p', true), tab('a'), tab('b'), tab('c')];
    expect(ids(splitCloseOthers(tabs, 'b').kept)).toEqual(['p', 'b']);
    expect(ids(splitCloseAll(tabs).kept)).toEqual(['p']);
    expect(ids(splitCloseAll(tabs).removed)).toEqual(['a', 'b', 'c']);
    expect(ids(splitCloseToRight(tabs, 1).removed)).toEqual(['b', 'c']);
  });

  it('nextActiveAfter prefers the surviving active tab, then the fallback, then the first', () => {
    const kept = [tab('p', true), tab('a')];
    expect(nextActiveAfter(kept, 'a', 'p')).toBe('a');
    expect(nextActiveAfter(kept, 'gone', 'a')).toBe('a');
    expect(nextActiveAfter(kept, 'gone')).toBe('p');
    expect(nextActiveAfter([], 'gone')).toBeNull();
  });
});
