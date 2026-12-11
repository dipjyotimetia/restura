/**
 * In-flight collection writes (bundled-file and directory-layout saves). The
 * desktop app waits on them before it exits, so a save followed by an
 * immediate quit cannot leave half-written YAML or a leftover staging folder.
 * Dependency-free so the quit path can import it without loading the writer.
 */
const inFlight = new Set<Promise<unknown>>();

/** Register a write; returns it unchanged. */
export function trackCollectionWrite<T>(write: Promise<T>): Promise<T> {
  inFlight.add(write);
  const settle = () => {
    inFlight.delete(write);
  };
  void write.then(settle, settle);
  return write;
}

/** Number of writes still running (for logs). */
export function pendingCollectionWrites(): number {
  return inFlight.size;
}

/**
 * Settles once every write started so far has finished, including writes
 * started while waiting (a bounded number of rounds). Never rejects.
 */
export async function whenCollectionWritesSettled(): Promise<void> {
  for (let round = 0; round < 5 && inFlight.size > 0; round++) {
    await Promise.allSettled([...inFlight]);
  }
}
