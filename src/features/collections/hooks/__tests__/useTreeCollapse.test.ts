import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { SIDEBAR_TREE_PRUNE_AT, useSidebarTreeStore } from '@/store/useSidebarTreeStore';
import type { Collection } from '@/types';
import { collapseAllTree, expandAllTree } from '../../lib/treeEvents';
import { useTreeCollapse } from '../useTreeCollapse';

const collections = [
  {
    id: 'c1',
    name: 'C',
    items: [
      { id: 'f1', name: 'F', type: 'folder', items: [{ id: 'f2', name: 'G', type: 'folder' }] },
    ],
  },
] as unknown as Collection[];

const setup = () => renderHook(() => useTreeCollapse(collections));

describe('useTreeCollapse', () => {
  beforeEach(() => useSidebarTreeStore.setState({ open: {} }));

  it('remembers closed rows for the next time the sidebar is shown', () => {
    const first = setup();
    act(() => first.result.current.toggle('f1'));
    act(() => first.result.current.toggle('c1'));
    first.unmount();

    const { result } = setup();
    expect([...result.current.collapsedFolders]).toEqual(['f1']);
    expect([...result.current.collapsedCollections]).toEqual(['c1']);
    act(() => result.current.expand(['c1', 'f1', 'f2']));
    expect(result.current.collapsedFolders.size + result.current.collapsedCollections.size).toBe(0);
    // Only the closed ones were written.
    expect(useSidebarTreeStore.getState().open).toEqual({ c1: true, f1: true });
    const before = useSidebarTreeStore.getState().open;
    act(() => result.current.expand(['c1']));
    expect(useSidebarTreeStore.getState().open).toBe(before);
  });

  it('collapse all and expand all reach nested folders', () => {
    const { result } = setup();
    act(() => collapseAllTree());
    expect([...result.current.collapsedFolders]).toEqual(['f1', 'f2']);
    expect([...result.current.collapsedCollections]).toEqual(['c1']);
    const before = useSidebarTreeStore.getState().open;
    act(() => collapseAllTree());
    expect(useSidebarTreeStore.getState().open).toBe(before);
    act(() => expandAllTree());
    expect(result.current.collapsedFolders.size).toBe(0);
  });

  it('forgets deleted rows once many have piled up', () => {
    const gone = Object.fromEntries(
      Array.from({ length: SIDEBAR_TREE_PRUNE_AT + 5 }, (_, i) => [`gone-${i}`, false])
    );
    useSidebarTreeStore.setState({ open: gone });
    const { result } = setup();
    act(() => result.current.toggle('f1'));
    expect(useSidebarTreeStore.getState().open).toEqual({ f1: false });

    // All still there: nothing to forget.
    const { prune } = useSidebarTreeStore.getState();
    useSidebarTreeStore.setState({ open: gone });
    prune(new Set(Object.keys(gone)));
    expect(useSidebarTreeStore.getState().open).toBe(gone);
  });
});
