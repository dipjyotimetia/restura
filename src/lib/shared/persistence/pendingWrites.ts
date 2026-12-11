/**
 * Work that was started and has not settled yet, so a shutdown path (the
 * desktop quit handshake) can wait for the last writes to land before the
 * window goes away. Tracking never changes a promise's result.
 */
export interface SettleTracker {
  track<T>(work: Promise<T>): Promise<T>;
  /**
   * Settles once all work tracked so far, and work tracked while waiting (a
   * bounded number of rounds), has settled. Never rejects.
   */
  whenSettled(): Promise<void>;
}

export function createSettleTracker(): SettleTracker {
  const inFlight = new Set<Promise<unknown>>();
  return {
    track<T>(work: Promise<T>): Promise<T> {
      inFlight.add(work);
      const settle = () => {
        inFlight.delete(work);
      };
      void work.then(settle, settle);
      return work;
    },
    async whenSettled(): Promise<void> {
      for (let round = 0; round < 5 && inFlight.size > 0; round++) {
        await Promise.allSettled([...inFlight]);
      }
    },
  };
}

/** Dexie persist writes and deletes (encrypt + put) issued and not yet settled. */
const persistWrites = createSettleTracker();

export function trackPersistWrite<T>(write: Promise<T>): Promise<T> {
  return persistWrites.track(write);
}

/** Settles once every persist write issued so far has landed or been dropped. */
export function whenPersistWritesSettled(): Promise<void> {
  return persistWrites.whenSettled();
}
