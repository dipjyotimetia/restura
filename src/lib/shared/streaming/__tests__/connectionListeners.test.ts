import { describe, expect, it, vi } from 'vitest';
import { createConnectionListeners } from '../connectionListeners';

describe('createConnectionListeners', () => {
  it('notifies subscribers until they unsubscribe', () => {
    const registry = createConnectionListeners();
    const listener = vi.fn();
    const off = registry.subscribe(listener);
    registry.notify('c1');
    off();
    registry.notify('c2');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('c1');
  });
});
