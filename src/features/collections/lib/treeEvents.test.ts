import { describe, expect, it, vi } from 'vitest';
import {
  COLLAPSE_ALL_TREE_EVENT,
  collapseAllTree,
  EXPAND_ALL_TREE_EVENT,
  expandAllTree,
} from './treeEvents';

describe('treeEvents', () => {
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
