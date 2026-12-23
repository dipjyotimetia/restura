import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '@/types';
import { filterCollectionTree } from '../../lib/sidebarSearch';
import { useTreeSelection } from '../useTreeSelection';

const leaf = (id: string, name: string): CollectionItem => ({ id, name, type: 'request' });
const collections: Collection[] = [
  {
    id: 'c',
    name: 'Shop',
    items: [
      leaf('a', 'get user'),
      { id: 'f', name: 'Folder', type: 'folder', items: [leaf('b', 'delete order')] },
      leaf('d', 'list user'),
    ],
  },
];

function setup(collapsed = new Set<string>()) {
  return renderHook(
    ({ query }) =>
      useTreeSelection(
        filterCollectionTree(collections, query),
        query ? new Set() : collapsed,
        query
      ),
    { initialProps: { query: '' } }
  );
}

describe('useTreeSelection', () => {
  it('ranges over the rows a search shows, never the hidden ones between them', () => {
    const { result, rerender } = setup();
    rerender({ query: 'user' });
    act(() => result.current.toggleSelect('c', 'a'));
    act(() => result.current.selectRange('c', 'd'));
    expect(result.current.selectedIn('c')).toEqual(['a', 'd']);
  });

  it('reaches into a folder that is collapsed outside the search', () => {
    const { result, rerender } = setup(new Set(['f']));
    rerender({ query: 'order' });
    act(() => result.current.toggleSelect('c', 'f'));
    act(() => result.current.selectRange('c', 'b'));
    expect(result.current.selectedIn('c')).toEqual(['f', 'b']);
  });

  it('drops the selection when the search changes', () => {
    const { result, rerender } = setup();
    act(() => result.current.toggleSelect('c', 'b'));
    rerender({ query: 'user' });
    expect(result.current.selectedIn('c')).toEqual([]);
  });

  it('toggles rows, and starts over from a row with no anchor in its collection', () => {
    const { result } = setup();
    act(() => result.current.toggleSelect('other', 'x'));
    act(() => result.current.selectRange('c', 'd'));
    expect([...result.current.selectedKeys]).toEqual(['c:d']);
    act(() => result.current.toggleSelect('c', 'd'));
    expect(result.current.selectedKeys.size).toBe(0);
    act(() => result.current.clearSelection());
    expect(result.current.selectedKeys.size).toBe(0);
  });
});
