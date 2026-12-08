/**
 * One forced rewrite after hydration. A persist `merge` that scrubs data (e.g.
 * web drops client-cert key material) only changes memory: zustand does not
 * write a same-version row back, so a restored backup would keep the plaintext
 * on disk until the next unrelated edit. `merge` calls `mark()` when it changed
 * something; `onHydrated(store)` (from `onRehydrateStorage`) then runs one no-op
 * update, which still triggers persist's write of the scrubbed state.
 */

import type { StoreApi } from 'zustand';

export interface RewriteAfterHydrate {
  /** Call from `merge` when the hydrated state differs from the stored row. */
  mark(): void;
  /** Call from `onRehydrateStorage` once the state is set; writes at most once per mark. */
  onHydrated<T>(store: Pick<StoreApi<T>, 'setState'>): void;
}

export function createRewriteAfterHydrate(): RewriteAfterHydrate {
  let pending = false;
  return {
    mark() {
      pending = true;
    },
    onHydrated<T>(store: Pick<StoreApi<T>, 'setState'>) {
      if (!pending) return;
      pending = false;
      store.setState((current: T) => current);
    },
  };
}
