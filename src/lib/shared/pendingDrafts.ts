/**
 * Text a field holds back until blur or Enter (a table's new row). A shortcut,
 * a native menu item or a quit acts without moving focus, so it calls
 * {@link commitPendingDrafts} first and then sees what is on screen.
 */
const drafts = new Set<() => void>();

/** Register a field's commit. It must do nothing when there is no draft. Returns the unregister. */
export function registerPendingDraft(commit: () => void): () => void {
  drafts.add(commit);
  return () => drafts.delete(commit);
}

export function commitPendingDrafts(): void {
  for (const commit of [...drafts]) commit();
}
