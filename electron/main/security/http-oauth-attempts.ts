export interface HttpOAuthAttempt {
  readonly signal: AbortSignal;
  beginCommit(): void;
}

/**
 * Main-owned concurrency and cancellation for future Desktop HTTP OAuth wiring.
 * The caller must supply the owner from the trusted IPC sender, not the payload.
 */
export function createHttpOAuthAttempts(maxActive = 4) {
  const active = new Map<number, { controller: AbortController; committing: boolean }>();

  function run(
    owner: number,
    authorize: (attempt: HttpOAuthAttempt) => Promise<void>
  ): Promise<void> {
    if (active.has(owner) || active.size >= maxActive) {
      return Promise.reject(
        new Error('An OAuth attempt is already active or the limit was reached')
      );
    }
    const controller = new AbortController();
    const attempt = { controller, committing: false };
    active.set(owner, attempt);
    return Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return authorize({
          signal: controller.signal,
          beginCommit() {
            controller.signal.throwIfAborted();
            if (attempt.committing) throw new Error('OAuth attempt already committed');
            attempt.committing = true;
          },
        });
      })
      .finally(() => {
        if (active.get(owner) === attempt) active.delete(owner);
      });
  }

  function cancel(owner: number): 'not-found' | 'cancelled' | 'too-late' {
    const attempt = active.get(owner);
    if (!attempt) return 'not-found';
    if (attempt.committing) return 'too-late';
    attempt.controller.abort();
    // Do not release the slot until the attempt has actually closed its resources.
    return 'cancelled';
  }

  function cancelAll(): void {
    for (const owner of active.keys()) cancel(owner);
  }

  return { run, cancel, cancelAll };
}
