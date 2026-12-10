import { useSettingsStore } from '../useSettingsStore';

/**
 * Resolves once the persisted settings have hydrated (at once when they have,
 * or when the store has no persistence). Decisions read from settings, such
 * as whether folder sync is on, must not use the in-memory defaults.
 */
export function whenSettingsHydrated(): Promise<void> {
  const persist = useSettingsStore.persist;
  if (!persist || persist.hasHydrated()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = persist.onFinishHydration(() => {
      unsubscribe();
      resolve();
    });
    // Hydration may have finished between the check and the subscription.
    if (persist.hasHydrated()) {
      unsubscribe();
      resolve();
    }
  });
}
