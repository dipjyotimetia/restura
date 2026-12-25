/**
 * Which folder's git command may be waiting for a remote right now. Kept
 * outside the dialog: it can be closed and opened again while a Sync runs, and
 * must then say so instead of showing an empty repository.
 */
import { useSyncExternalStore } from 'react';

export type GitNetworkOp = 'Sync' | 'Fetch' | 'Pull' | 'Push';

const running = new Map<string, GitNetworkOp>();
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

/** Run `op` for a folder and mark it while it lasts. */
export async function asNetworkOp<T>(
  directoryPath: string | null,
  op: GitNetworkOp,
  run: () => Promise<T>
): Promise<T> {
  if (!directoryPath) return run();
  running.set(directoryPath, op);
  notify();
  try {
    return await run();
  } finally {
    running.delete(directoryPath);
    notify();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGitNetworkOp(directoryPath: string | null): GitNetworkOp | null {
  return useSyncExternalStore(subscribe, () =>
    directoryPath ? (running.get(directoryPath) ?? null) : null
  );
}
