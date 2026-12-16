import { describe, expect, it, vi } from 'vitest';
import { StreamRunGuard } from '../streamRunGuard';

function handle(streamId: string) {
  return { streamId, cancel: vi.fn() };
}

describe('StreamRunGuard', () => {
  it('keeps handles of the current run and cancels them on stop', () => {
    const guard = new StreamRunGuard();
    const generation = guard.begin();
    const a = handle('a');
    expect(guard.adopt(generation, a)).toBe(true);
    expect(a.cancel).not.toHaveBeenCalled();

    guard.stopAll();
    expect(a.cancel).toHaveBeenCalledOnce();
    expect(guard.isCurrent(generation)).toBe(false);
  });

  it('cancels a handle that finishes starting after Stop', () => {
    const guard = new StreamRunGuard();
    const generation = guard.begin();
    guard.stopAll();

    const late = handle('late');
    expect(guard.adopt(generation, late)).toBe(false);
    expect(late.cancel).toHaveBeenCalledOnce();
  });

  it('cancels a late handle from a superseded run without touching the new run', () => {
    const guard = new StreamRunGuard();
    const first = guard.begin();
    const second = guard.begin();
    const current = handle('current');
    guard.adopt(second, current);

    const late = handle('late');
    expect(guard.adopt(first, late)).toBe(false);
    expect(late.cancel).toHaveBeenCalledOnce();
    expect(current.cancel).not.toHaveBeenCalled();
    expect(guard.isCurrent(second)).toBe(true);
    expect(guard.isCurrent(first)).toBe(false);
  });

  it('reads as stale inside a cancel that ends synchronously', () => {
    const guard = new StreamRunGuard();
    const generation = guard.begin();
    let currentDuringCancel: boolean | undefined;
    guard.adopt(generation, {
      streamId: 's',
      cancel: () => {
        currentDuringCancel = guard.isCurrent(generation);
      },
    });
    guard.stopAll();
    expect(currentDuringCancel).toBe(false);
  });

  it('a new run cancels the previous run streams', () => {
    const guard = new StreamRunGuard();
    const first = guard.begin();
    const old = handle('old');
    guard.adopt(first, old);
    guard.begin();
    expect(old.cancel).toHaveBeenCalledOnce();
  });
});
