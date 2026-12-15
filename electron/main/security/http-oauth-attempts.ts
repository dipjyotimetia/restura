/**
 * Main-owned concurrency and cancellation for future Desktop HTTP OAuth wiring.
 * The caller must supply the owner from the trusted IPC sender, not the payload.
 */
export function createHttpOAuthAttempts(maxActive = 4) {
  const active = new Map<number, AbortController>();

  function run(owner: number, authorize: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (active.has(owner) || active.size >= maxActive) {
      return Promise.reject(
        new Error('An OAuth attempt is already active or the limit was reached')
      );
    }
    const controller = new AbortController();
    active.set(owner, controller);
    return Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return authorize(controller.signal);
      })
      .finally(() => {
        if (active.get(owner) === controller) active.delete(owner);
      });
  }

  function cancel(owner: number): boolean {
    const attempt = active.get(owner);
    if (!attempt) return false;
    attempt.abort();
    // Do not release the slot until the attempt has actually closed its resources.
    return true;
  }

  function cancelAll(): void {
    for (const attempt of active.values()) attempt.abort();
  }

  return { run, cancel, cancelAll };
}
