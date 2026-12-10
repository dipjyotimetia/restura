/**
 * Per-directory "an in-app git operation is changing this folder" marker. The
 * watcher can report git's own file writes before `reloadAfterGitChange` runs
 * (a Sync still pushing, a merge left for the user): while the marker is set,
 * those events are treated as git's, so Keep local never re-saves over them.
 */

/** Longer than the watcher's awaitWriteFinish (300 ms) plus its 250 ms debounce. */
export const GIT_OP_GRACE_MS = 1500;

const running = new Map<string, number>();
const graceUntil = new Map<string, number>();

export function beginGitOp(directoryPath: string): void {
  running.set(directoryPath, (running.get(directoryPath) ?? 0) + 1);
}

/** The op finished: the marker stays for `graceMs` to cover late watcher events. */
export function endGitOp(directoryPath: string, graceMs: number = GIT_OP_GRACE_MS): void {
  const left = (running.get(directoryPath) ?? 1) - 1;
  if (left > 0) running.set(directoryPath, left);
  else running.delete(directoryPath);
  if (graceMs > 0) graceUntil.set(directoryPath, Date.now() + graceMs);
  else graceUntil.delete(directoryPath);
}

export function isGitOpActive(directoryPath: string): boolean {
  if ((running.get(directoryPath) ?? 0) > 0) return true;
  const until = graceUntil.get(directoryPath);
  if (until === undefined) return false;
  if (Date.now() < until) return true;
  graceUntil.delete(directoryPath);
  return false;
}
