import { describe, expect, it } from 'vitest';
import {
  pendingCollectionWrites,
  trackCollectionWrite,
  whenCollectionWritesSettled,
} from './write-tracker';

describe('collection write tracker', () => {
  it('waits for every tracked write, including a failed one, and forgets settled writes', async () => {
    let finishOk: () => void = () => {};
    let failWrite: (error: Error) => void = () => {};
    const ok = trackCollectionWrite(
      new Promise<void>((resolve) => {
        finishOk = resolve;
      })
    );
    const failed = trackCollectionWrite(
      new Promise<void>((_resolve, reject) => {
        failWrite = reject;
      })
    );
    failed.catch(() => undefined);
    expect(pendingCollectionWrites()).toBe(2);

    let settled = false;
    const waiting = whenCollectionWritesSettled().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    finishOk();
    failWrite(new Error('disk full'));
    await waiting;
    await ok;
    expect(settled).toBe(true);
    expect(pendingCollectionWrites()).toBe(0);
  });

  it('resolves at once when nothing is in flight', async () => {
    await expect(whenCollectionWritesSettled()).resolves.toBeUndefined();
  });
});
