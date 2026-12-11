import { describe, expect, it } from 'vitest';
import { createSettleTracker, trackPersistWrite, whenPersistWritesSettled } from '../pendingWrites';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('createSettleTracker', () => {
  it('settles at once when nothing is in flight', async () => {
    await expect(createSettleTracker().whenSettled()).resolves.toBeUndefined();
  });

  it('waits for tracked work, without changing its result', async () => {
    const tracker = createSettleTracker();
    const ok = deferred<string>();
    const failed = deferred<string>();
    const okResult = tracker.track(ok.promise);
    const failedResult = tracker.track(failed.promise);
    failedResult.catch(() => undefined);

    let settled = false;
    const waiting = tracker.whenSettled().then(() => {
      settled = true;
    });
    await tick();
    expect(settled).toBe(false);

    ok.resolve('written');
    failed.reject(new Error('quota'));
    await waiting;

    expect(settled).toBe(true);
    await expect(okResult).resolves.toBe('written');
    await expect(failedResult).rejects.toThrow('quota');
  });

  it('also waits for work tracked while waiting, for a bounded number of rounds', async () => {
    const tracker = createSettleTracker();
    let started = 0;
    let stopped = false;
    // Each write, once it lands, starts another: a chain that never ends on its own.
    const startWrite = (): Promise<void> => {
      started++;
      const write = tick();
      void write.then(() => {
        if (!stopped) tracker.track(startWrite());
      });
      return write;
    };
    tracker.track(startWrite());

    await tracker.whenSettled();
    stopped = true;

    // Five rounds were awaited; the sixth write was started but not waited for.
    expect(started).toBe(6);
  });
});

describe('persist write tracking', () => {
  it('waits for every persist write issued so far', async () => {
    const write = deferred<void>();
    void trackPersistWrite(write.promise);
    let settled = false;
    const waiting = whenPersistWritesSettled().then(() => {
      settled = true;
    });
    await tick();
    expect(settled).toBe(false);

    write.resolve();
    await waiting;
    expect(settled).toBe(true);
  });
});
