interface PersistedStore {
  persist?: {
    hasHydrated: () => boolean;
    onFinishHydration: (listener: () => void) => () => void;
  };
}

/** Wait for a store's saved state: what is added before would be replaced by it. */
export async function waitForHydration({ persist }: PersistedStore): Promise<void> {
  if (!persist || persist.hasHydrated()) return;
  await new Promise<void>((resolve) => {
    const stop = persist.onFinishHydration(() => {
      stop();
      resolve();
    });
  });
}
