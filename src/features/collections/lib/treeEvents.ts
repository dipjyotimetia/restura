/** Window events the sidebar tree listens for (palette actions, header buttons). */
export const COLLAPSE_ALL_TREE_EVENT = 'restura:tree-collapse-all';
export const EXPAND_ALL_TREE_EVENT = 'restura:tree-expand-all';

export function collapseAllTree(): void {
  window.dispatchEvent(new Event(COLLAPSE_ALL_TREE_EVENT));
}

export function expandAllTree(): void {
  window.dispatchEvent(new Event(EXPAND_ALL_TREE_EVENT));
}
