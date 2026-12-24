import type { PersistStorage, StorageValue } from 'zustand/middleware';
import { commitPendingDrafts } from './pendingDrafts';
import {
  captureStorageWriteGate,
  setStorageItemGated,
  type WriteGate,
} from './persistence/hydrationGate';

/**
 * Wrap a persist storage so rapid `setItem` calls coalesce into one write.
 *
 * Some stores mutate many times in quick succession (the AI chat appends
 * RAF-batched deltas ~60×/s; an eval run appends a result per completed cell).
 * Each write re-serializes AND AES-GCM-encrypts the ENTIRE table with a
 * PBKDF2-derived key — without debouncing, an N-item burst is O(N²) write
 * volume and dozens of key derivations per second. Debouncing collapses it to a
 * trailing write `waitMs` after activity stops, with `maxWaitMs` so a long burst
 * still checkpoints, plus a flush on page hide so the final state isn't lost.
 * `getItem`/`removeItem` pass through; persistence is best-effort either way.
 *
 * The inner Dexie adapter's write gate (pre-hydration snapshot, peer-write
 * generation) is captured when a snapshot is RECEIVED, not when it is flushed:
 * a snapshot received before hydration settled is still recognised as built on
 * defaults when the timer fires after hydration, and is not written over the row.
 */
/** Flush of every debounced storage created so far (one per store). */
const flushers = new Set<() => Promise<void>>();

/**
 * Write every pending debounced snapshot now and resolve once those writes
 * have been handed to their storage and settled. The desktop quit handshake
 * calls it so the last edits before quit are not left on a timer.
 */
export async function flushDebouncedStorage(): Promise<void> {
  await Promise.all([...flushers].map((flush) => flush()));
}

export function debouncedStorage<T>(
  inner: PersistStorage<T>,
  waitMs: number,
  maxWaitMs: number
): PersistStorage<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstPendingAt = 0;
  let pending: { name: string; value: StorageValue<T>; gate: WriteGate | undefined } | null = null;

  const flush = (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    firstPendingAt = 0;
    const p = pending;
    pending = null;
    if (!p) return Promise.resolve();
    // Best-effort like every persist write: a failure must not reject a caller.
    return setStorageItemGated(inner, p.name, p.value, p.gate).catch(() => undefined);
  };
  const flushNow = (): void => {
    void flush();
  };
  flushers.add(flush);

  if (typeof window !== 'undefined') {
    const onLeave = () => {
      commitPendingDrafts();
      flushNow();
    };
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('beforeunload', onLeave);
    // pagehide/beforeunload are not guaranteed on desktop quit or mobile
    // backgrounding; a hidden document is the last reliable chance to start the
    // write (the inner adapter serializes it per name, so it cannot be overtaken).
    // On desktop, main also asks the renderer to flush before quit and waits
    // for the answer (flushDebouncedStorage, via the quit handshake).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushNow();
    });
  }

  return {
    getItem: (name) => inner.getItem(name),
    removeItem: (name) => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
      firstPendingAt = 0;
      return inner.removeItem(name);
    },
    setItem: (name, value) => {
      // A different name must not silently replace another name's pending snapshot.
      if (pending && pending.name !== name) flushNow();
      pending = { name, value, gate: captureStorageWriteGate(inner, name) };
      const now = Date.now();
      if (firstPendingAt === 0) firstPendingAt = now;
      if (timer) clearTimeout(timer);
      // Shrink the delay as we approach maxWait so a continuous burst still
      // checkpoints rather than starving the trailing write indefinitely.
      const delay = Math.max(0, Math.min(waitMs, maxWaitMs - (now - firstPendingAt)));
      timer = setTimeout(flushNow, delay);
    },
  };
}
