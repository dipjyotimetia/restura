import type { StreamHandle } from './llmClient';

/**
 * Tracks the streams of one Playground run so Stop is total. A stream handle
 * only exists once its start call resolves, and starts resolve one by one: a
 * Stop (or unmount, or a new run) that lands while some are still starting
 * must cancel those late handles as they arrive and drop their events.
 *
 * Each run takes a generation token. `adopt` keeps a handle that belongs to
 * the current run and cancels any other on the spot; `isCurrent` tells event
 * callbacks whether their run is still the live one.
 */
export class StreamRunGuard {
  private generation = 0;
  private handles: StreamHandle[] = [];

  /** Start a new run, stopping whatever the previous one still has open. */
  begin(): number {
    this.stopAll();
    return this.generation;
  }

  isCurrent(generation: number): boolean {
    return generation === this.generation;
  }

  /** Keep a started stream for this run; cancel it at once if the run is over. */
  adopt(generation: number, handle: StreamHandle): boolean {
    if (!this.isCurrent(generation)) {
      handle.cancel();
      return false;
    }
    this.handles.push(handle);
    return true;
  }

  /** End the current run: later handles and events from it are rejected. */
  stopAll(): void {
    // Bump first, so a cancel that ends synchronously already reads as stale.
    this.generation += 1;
    const handles = this.handles;
    this.handles = [];
    for (const handle of handles) handle.cancel();
  }
}
