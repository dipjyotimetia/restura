import type { PersistStorage, StorageValue } from 'zustand/middleware';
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
export function debouncedStorage<T>(
  inner: PersistStorage<T>,
  waitMs: number,
  maxWaitMs: number
): PersistStorage<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstPendingAt = 0;
  let pending: { name: string; value: StorageValue<T>; gate: WriteGate | undefined } | null = null;

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    firstPendingAt = 0;
    const p = pending;
    pending = null;
    if (p) void setStorageItemGated(inner, p.name, p.value, p.gate);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    // pagehide/beforeunload are not guaranteed on desktop quit or mobile
    // backgrounding; a hidden document is the last reliable chance to start the
    // write (the inner adapter serializes it per name, so it cannot be overtaken).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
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
      if (pending && pending.name !== name) flush();
      pending = { name, value, gate: captureStorageWriteGate(inner, name) };
      const now = Date.now();
      if (firstPendingAt === 0) firstPendingAt = now;
      if (timer) clearTimeout(timer);
      // Shrink the delay as we approach maxWait so a continuous burst still
      // checkpoints rather than starving the trailing write indefinitely.
      const delay = Math.max(0, Math.min(waitMs, maxWaitMs - (now - firstPendingAt)));
      timer = setTimeout(flush, delay);
    },
  };
}
