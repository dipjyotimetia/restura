import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '@/types';
import { collapseState, LARGE_COLLECTION_ITEMS, limitTree } from './treeCollapse';

const req = (id: string): CollectionItem => ({ id, name: id, type: 'request' });
const folder = (id: string, items?: CollectionItem[]): CollectionItem => ({
  id,
  name: id,
  type: 'folder',
  ...(items && { items }),
});
const requests = (n: number, prefix = 'r') =>
  Array.from({ length: n }, (_, i) => req(`${prefix}${i}`));
const collection = (id: string, items: CollectionItem[]): Collection => ({ id, name: id, items });

const small = collection('small', [folder('s1', [folder('s2', [req('a')])])]);
const large = collection('large', [folder('l1', requests(LARGE_COLLECTION_ITEMS)), folder('l2')]);
const flat = collection('flat', requests(LARGE_COLLECTION_ITEMS + 1));

describe('collapseState', () => {
  it('starts a small collection open and the folders of a large one closed', () => {
    const s = collapseState([small, large, flat], {}, new Map());
    expect([...s.collapsedFolders]).toEqual(['l1', 'l2']);
    // A long top level has no folder to close, so the collection itself is.
    expect([...s.collapsedCollections]).toEqual(['flat']);
    expect(s.ids).toEqual(['small', 's1', 's2', 'large', 'l1', 'l2', 'flat']);
  });

  it('puts what the user chose before the default', () => {
    const open = { small: false, s2: false, l1: true, flat: true };
    const s = collapseState([small, large, flat], open, new Map());
    expect([...s.collapsedFolders]).toEqual(['s2', 'l2']);
    expect([...s.collapsedCollections]).toEqual(['small']);
  });

  it('keeps the verdict when a collection grows past the limit', () => {
    const seen = new Map<string, boolean>();
    const before = collection('c', [folder('f', requests(LARGE_COLLECTION_ITEMS - 1))]);
    expect(collapseState([before], {}, seen).collapsedFolders.size).toBe(0);
    const after = collection('c', [folder('f', requests(LARGE_COLLECTION_ITEMS + 50))]);
    expect(collapseState([after], {}, seen).collapsedFolders.size).toBe(0);
    expect(collapseState([after], {}, new Map()).collapsedFolders.size).toBe(1);
  });
});

describe('limitTree', () => {
  it('returns the same list when everything fits', () => {
    const all = [small, large];
    expect(limitTree(all, 1_000)).toEqual({ collections: all, hidden: 0 });
    expect(limitTree(all, 1_000).collections).toBe(all);
  });

  it('keeps the first items in order, with the folders around them', () => {
    const c = collection('c', [
      folder('f', [req('1'), req('2'), req('3')]),
      folder('g', [req('4')]),
      req('5'),
    ]);
    const out = limitTree([small, c, flat], 6);
    expect(out.collections.map((x) => x.id)).toEqual(['small', 'c']);
    expect(out.collections[0]).toBe(small);
    expect(out.collections[1]?.items.map((i) => [i.id, i.items?.map((x) => x.id)])).toEqual([
      ['f', ['1', '2']],
    ]);
    // 3, g, 4, 5 and the flat collection.
    expect(out.hidden).toBe(4 + LARGE_COLLECTION_ITEMS + 1);
  });
});
