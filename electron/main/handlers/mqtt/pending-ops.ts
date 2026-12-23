type Refusal = { success: false; error: string };

/**
 * The publish / subscribe / unsubscribe calls still waiting on mqtt.js, which
 * never calls back a packet it queued while offline once the client ends.
 */
export class PendingOps {
  private readonly waiting = new Set<() => void>();

  /** Await one mqtt.js callback, or the end of the connection if that comes first. */
  call<T extends { success: boolean; error?: string }>(
    start: (resolve: (result: T | Refusal) => void) => void
  ): Promise<T | Refusal> {
    return new Promise((resolve) => {
      const closed = () => settle({ success: false, error: 'Not connected' });
      const settle = (result: T | Refusal) => {
        this.waiting.delete(closed);
        resolve(result);
      };
      this.waiting.add(closed);
      start(settle);
    });
  }

  /** The connection ended: answer every call still waiting. */
  settleAll(): void {
    for (const settle of [...this.waiting]) settle();
  }
}
