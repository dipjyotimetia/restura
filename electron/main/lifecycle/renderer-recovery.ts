/**
 * What to do when a renderer process exits. `clean-exit` is a normal
 * navigation away. The first crash reloads the window; a second one stops
 * so a broken page cannot reload forever.
 */
export type RendererGoneAction = 'ignore' | 'reload' | 'give-up';

export function rendererGoneAction(reloadsAlready: number, reason: string): RendererGoneAction {
  if (reason === 'clean-exit') return 'ignore';
  if (reloadsAlready >= 1) return 'give-up';
  return 'reload';
}

/** A load that survives this long counts as stable and refunds the reload budget. */
export const STABLE_LOAD_MS = 60_000;

/**
 * Per-window crash-reload budget. Without a refund one early crash would
 * disable auto-reload for the rest of a long session; a renderer that stays up
 * for `stableMs` after a load earns its budget back, while a crash loop (which
 * dies before the timer fires) still gives up.
 */
export function createReloadTracker(stableMs: number = STABLE_LOAD_MS) {
  let reloads = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancelTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return {
    count: () => reloads,
    recordReload: () => {
      reloads += 1;
    },
    reset: () => {
      cancelTimer();
      reloads = 0;
    },
    /** Call on a successful load; arms the stability timer. */
    markLoaded: () => {
      cancelTimer();
      timer = setTimeout(() => {
        reloads = 0;
        timer = null;
      }, stableMs);
      timer.unref?.();
    },
    /** Call when the renderer dies; a crash before the timer fires keeps the count. */
    markCrashed: cancelTimer,
  };
}
