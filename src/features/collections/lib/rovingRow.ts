/** Roving tabindex: exactly one row in the tree is in the tab order. */
export function setRovingRow(rows: readonly HTMLElement[], row: HTMLElement | undefined) {
  if (!row) return;
  for (const other of rows) if (other !== row && other.tabIndex !== -1) other.tabIndex = -1;
  row.tabIndex = 0;
}

/** Make `row` the row Tab reaches in its tree. */
export function makeTabStop(row: HTMLElement): void {
  const tree = row.closest('[role="tree"]');
  if (tree) setRovingRow(Array.from(tree.querySelectorAll<HTMLElement>('[data-tree-row]')), row);
}
