/**
 * Persist writes that failed (a full disk, an I/O error), kept until they land.
 *
 * Once IndexedDB's backing store has failed, its connection stays unusable, so
 * nothing would be saved again before a restart. Here the newest change of each
 * row is held, the user is told, and the database is reopened and written again
 * until everything is saved.
 */

import { db } from '../database';
import { isDbClosed, signalSaveState } from './storageEvents';

const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 30_000;

const held = new Map<string, () => Promise<void>>();
let timer: ReturnType<typeof setTimeout> | undefined;
let delay = FIRST_RETRY_MS;

/** True when the database takes a write, reopening it first if it does not. */
export async function databaseWorks(): Promise<boolean> {
  // Closed for a schema upgrade in another window: only a reload helps.
  if (isDbClosed()) return false;
  const probe = async () => {
    await db.metadata.put({ key: 'write-check', value: '' });
    await db.metadata.delete('write-check');
  };
  try {
    await probe();
    return true;
  } catch {
    try {
      db.close({ disableAutoOpen: false });
      await db.open();
      await probe();
      return true;
    } catch {
      return false;
    }
  }
}

function schedule(): void {
  if (timer !== undefined) return;
  timer = setTimeout(() => {
    timer = undefined;
    delay = Math.min(delay * 2, LONGEST_RETRY_MS);
    void retryFailedWrites().then((saved) => {
      if (!saved) schedule();
    });
  }, delay);
}

export function holdFailedWrite(key: string, retry: () => Promise<void>): void {
  held.set(key, retry);
  signalSaveState(true);
  schedule();
}

/** The row's newest change was saved, or no longer has to be. */
export function writeLanded(key: string): void {
  if (!held.delete(key) || held.size > 0) return;
  clearTimeout(timer);
  timer = undefined;
  delay = FIRST_RETRY_MS;
  signalSaveState(false);
}

/** Write everything held again. True when nothing is left unsaved. */
export async function retryFailedWrites(): Promise<boolean> {
  if (held.size === 0) return true;
  if (!(await databaseWorks())) return false;
  // Each retry reports back through writeLanded / holdFailedWrite.
  await Promise.all([...held.values()].map((retry) => retry()));
  return held.size === 0;
}

export function resetFailedWritesForTests(): void {
  held.clear();
  clearTimeout(timer);
  timer = undefined;
  delay = FIRST_RETRY_MS;
}
