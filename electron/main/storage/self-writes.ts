/**
 * Self-write suppression for collection watchers: the content Restura itself
 * wrote (or deleted) per path, so the watcher event a write causes is not
 * reported to the renderer as an external change. Content-based: an external
 * edit that lands during a Restura write still differs and is still reported.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as path from 'node:path';

export type WatchEventType = 'change' | 'add' | 'unlink';
export interface PendingWatchEvent {
  type: WatchEventType;
  filePath: string;
  /** Content observed when the event arrived, before a later write can replace it. */
  observedFingerprint?: string | null;
}
export interface SelfWriteState {
  active: boolean;
  /** Expected post-write content hash, or null when Restura deleted the file. */
  expected: Map<string, string | null>;
  queued: PendingWatchEvent[];
}

export const selfWriteStates = new Map<string, SelfWriteState>();

/** Files a collection save owns; anything else (OWS artefacts) is carried across saves. */
function isCollectionSaveFile(filePath: string): boolean {
  return /\.ya?ml$/i.test(filePath) || path.basename(filePath) === '.restura-managed-files.json';
}

function carried(expected: Map<string, string | null> | undefined) {
  return [...(expected ?? [])].filter(([filePath]) => !isCollectionSaveFile(filePath));
}

/** A collection save starts: queue events, keep other writes' expectations. */
export function beginCollectionSave(
  dirKey: string,
  expected: Map<string, string | null>
): SelfWriteState {
  const state: SelfWriteState = {
    active: true,
    expected: new Map([...carried(selfWriteStates.get(dirKey)?.expected), ...expected]),
    queued: [],
  };
  selfWriteStates.set(dirKey, state);
  return state;
}

/** The save wrote `expected`; other writes' expectations survive. */
export function settleCollectionSave(
  state: SelfWriteState,
  expected: Map<string, string | null>
): void {
  state.expected = new Map([...carried(state.expected), ...expected]);
}

/**
 * Writes Restura made outside a collection save (OWS workflow artefacts):
 * `files` maps a path relative to `watchedDirectory` to the content written,
 * or null for a delete. The hash is of what was written, not a re-read.
 */
export function recordSelfWrites(
  dirKey: string,
  watchedDirectory: string,
  files: Record<string, string | null>
): void {
  const state = selfWriteStates.get(dirKey) ?? { active: false, expected: new Map(), queued: [] };
  selfWriteStates.set(dirKey, state);
  for (const [relativePath, content] of Object.entries(files)) {
    state.expected.set(
      path.join(watchedDirectory, relativePath),
      content === null ? null : createHash('sha256').update(content, 'utf8').digest('hex')
    );
  }
}

/**
 * recordSelfWrites, plus an undo for a write that failed. The undo drops only
 * what this call registered and is still in place (restoring what it
 * replaced), and keeps a delete that did happen on disk: its event is ours.
 */
export function recordSelfWritesUndoable(
  dirKey: string,
  watchedDirectory: string,
  files: Record<string, string | null>
): () => void {
  const expected = () => selfWriteStates.get(dirKey)?.expected;
  const paths = Object.keys(files).map((rel) => path.join(watchedDirectory, rel));
  const previous = new Map(paths.map((p) => [p, expected()?.get(p)]));
  const existed = new Set(paths.filter((p) => existsSync(p)));
  recordSelfWrites(dirKey, watchedDirectory, files);
  const registered = new Map(paths.map((p) => [p, expected()?.get(p)]));
  return () => {
    const map = expected();
    for (const p of paths) {
      if (!map?.has(p) || map.get(p) !== registered.get(p)) continue;
      if (registered.get(p) === null && existed.has(p) && !existsSync(p)) continue;
      const before = previous.get(p);
      if (before === undefined) map.delete(p);
      else map.set(p, before);
    }
  };
}
