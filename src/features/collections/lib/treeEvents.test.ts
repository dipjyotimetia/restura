import { describe, expect, it, vi } from 'vitest';
import type { Collection } from '@/types';
import {
  allFolderIds,
  COLLAPSE_ALL_TREE_EVENT,
  collapseAllTree,
  EXPAND_ALL_TREE_EVENT,
  expandAllTree,
} from './treeEvents';

describe('treeEvents', () => {
  it('collects nested folder ids only', () => {
    const collections = [
      {
        id: 'c1',
        name: 'C',
        items: [
          {
            id: 'f1',
            type: 'folder',
            name: 'F',
            items: [{ id: 'f2', type: 'folder', name: 'G', items: [] }],
          },
          { id: 'r1', type: 'request', name: 'R' },
        ],
      },
    ] as unknown as Collection[];
    expect(allFolderIds(collections).sort()).toEqual(['f1', 'f2']);
  });

  it('dispatches collapse and expand events', () => {
    const onCollapse = vi.fn();
    const onExpand = vi.fn();
    window.addEventListener(COLLAPSE_ALL_TREE_EVENT, onCollapse);
    window.addEventListener(EXPAND_ALL_TREE_EVENT, onExpand);
    collapseAllTree();
    expandAllTree();
    expect(onCollapse).toHaveBeenCalledOnce();
    expect(onExpand).toHaveBeenCalledOnce();
    window.removeEventListener(COLLAPSE_ALL_TREE_EVENT, onCollapse);
    window.removeEventListener(EXPAND_ALL_TREE_EVENT, onExpand);
  });
});
