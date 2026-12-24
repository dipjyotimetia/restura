/**
 * Time budget for one `ScriptExecutor.eval()`.
 *
 * Two ceilings apply. Synchronous work (the user script, its promise jobs, the
 * host settles that run them) counts against the CPU ceiling, which stays the
 * sync ceiling even when host bridges are wired. Wall-clock time, waits on a
 * pending host call (`pm.sendRequest`, `pm.vault.*`, `rs.judge`) included,
 * counts against the wall ceiling (the longer async one when bridges are
 * wired). Before this split the async ceiling covered everything once bridges
 * were wired, so `while (true) {}` froze the app for 30 s instead of 5 s.
 *
 * The CPU clock runs in segments: it starts with the eval, pauses while the eval
 * yields to the host, and `run()` puts work that happens during that wait (a
 * host settle and its job drain) back on it.
 */
export class EvalBudget {
  private active = false;
  /** CPU time of the closed segments. */
  private spentMs = 0;
  /** Start of the open segment, or undefined while the eval waits on the host. */
  private segmentStart: number | undefined;
  /** The ceiling that stopped this eval, for its timeout message. */
  private stoppedAtMs: number | undefined;

  /** Start an eval's budget, with the CPU clock running from `now`. */
  begin(now: number): void {
    this.active = true;
    this.spentMs = 0;
    this.segmentStart = now;
    this.stoppedAtMs = undefined;
  }

  /** The eval is over: nothing counts until the next `begin()`. */
  end(): void {
    this.active = false;
    this.segmentStart = undefined;
  }

  /** CPU time used so far, the open segment included. */
  cpuMs(now: number): number {
    return this.spentMs + (this.segmentStart === undefined ? 0 : now - this.segmentStart);
  }

  /**
   * True when either ceiling is exceeded at `now` (CPU first). The first
   * ceiling that trips is kept for the timeout message.
   */
  exceeded(startedAt: number, cpuCeilingMs: number, wallCeilingMs: number): boolean {
    const now = Date.now();
    if (this.cpuMs(now) > cpuCeilingMs) return this.stop(cpuCeilingMs);
    if (now - startedAt > wallCeilingMs) return this.stop(wallCeilingMs);
    return false;
  }

  /** Record that `ceilingMs` stopped the eval (the first one wins). Returns true. */
  stop(ceilingMs: number): true {
    if (this.stoppedAtMs === undefined) this.stoppedAtMs = ceilingMs;
    return true;
  }

  /** The ceiling that stopped the eval, or `fallbackMs` when none was recorded. */
  stoppedAt(fallbackMs: number): number {
    return this.stoppedAtMs ?? fallbackMs;
  }

  /** Stop the CPU clock: the eval is about to wait on the host. */
  pause(): void {
    if (this.segmentStart === undefined) return;
    this.spentMs += Date.now() - this.segmentStart;
    this.segmentStart = undefined;
  }

  /** Restart the CPU clock (no-op outside an eval or when it runs). */
  resume(): void {
    if (this.active && this.segmentStart === undefined) this.segmentStart = Date.now();
  }

  /** Run `work` off the CPU clock, restoring the running state after it. */
  exclude<T>(work: () => T): T {
    const wasRunning = this.segmentStart !== undefined;
    this.pause();
    try {
      return work();
    } finally {
      if (wasRunning) this.resume();
    }
  }

  /** Run `work` on the CPU clock, restoring the paused state after it. */
  run<T>(work: () => T): T {
    if (!this.active || this.segmentStart !== undefined) return work();
    this.segmentStart = Date.now();
    try {
      return work();
    } finally {
      this.pause();
    }
  }
}
