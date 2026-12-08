/**
 * One forced rewrite after hydration. A persist `merge` that scrubs data (e.g.
 * web drops client-cert key material) only changes memory: zustand does not
 * write a same-version row back, so a restored backup would keep the plaintext
 * on disk until the next unrelated edit. `merge` calls `mark()` when it changed
 * something; `onHydrated(store)` (from `onRehydrateStorage`) then runs one no-op
 * update, which still triggers persist's write of the scrubbed state.
 *
 * `scrub` / `scrubEach` are the one rule for "did the scrub change anything":
 * scrubbers return the same object when there was nothing to remove, so a
 * changed reference is a change and marks the rewrite.
 */

import type { StoreApi } from 'zustand';

export interface RewriteAfterHydrate {
  /** Call from `merge` when the hydrated state differs from the stored row. */
  mark(): void;
  /** `scrubber(value)`; marks when it returned a different object. */
  scrub<V>(value: V, scrubber: (value: V) => V): V;
  /** `scrubber` over each entry; marks when any changed. The original list when none did. */
  scrubEach<V>(list: readonly V[], scrubber: (value: V) => V): V[];
  /** Call from `onRehydrateStorage` once the state is set; writes at most once per mark. */
  onHydrated<T>(store: Pick<StoreApi<T>, 'setState'>): void;
}

export function createRewriteAfterHydrate(): RewriteAfterHydrate {
  let pending = false;
  return {
    mark() {
      pending = true;
    },
    scrub(value, scrubber) {
      const next = scrubber(value);
      if (next !== value) pending = true;
      return next;
    },
    scrubEach(list, scrubber) {
      let changed = false;
      const next = list.map((entry) => {
        const scrubbed = scrubber(entry);
        if (scrubbed !== entry) changed = true;
        return scrubbed;
      });
      if (!changed) return list as typeof next;
      pending = true;
      return next;
    },
    onHydrated<T>(store: Pick<StoreApi<T>, 'setState'>) {
      if (!pending) return;
      pending = false;
      store.setState((current: T) => current);
    },
  };
}
