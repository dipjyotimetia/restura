import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RequestTab } from '@/types';
import {
  bindTabConnectionCapture,
  rememberClosed,
  restoreClosedConnection,
} from '../tabConnections';

const tab = (id: string) => ({ id, response: { status: 200 } }) as unknown as RequestTab;

describe('connections of closed tabs', () => {
  afterEach(() => bindTabConnectionCapture(() => null));

  it('are given back once, and forgotten with the oldest closed tab', () => {
    const restore = vi.fn();
    bindTabConnectionCapture(
      ({ id }) =>
        (target) =>
          restore(id, target.id)
    );

    let stack = rememberClosed([], [tab('first'), tab('second')]);
    expect(stack[0]?.response).toBeNull();
    for (let i = 0; i < 19; i++) stack = rememberClosed(stack, [tab(`t${i}`)]);

    expect(stack).toHaveLength(20);
    expect(stack[0]?.id).toBe('second');
    restoreClosedConnection('first', tab('new'));
    expect(restore).not.toHaveBeenCalled();
    restoreClosedConnection('second', tab('new'));
    restoreClosedConnection('second', tab('newer'));
    expect(restore.mock.calls).toEqual([['second', 'new']]);
  });
});
