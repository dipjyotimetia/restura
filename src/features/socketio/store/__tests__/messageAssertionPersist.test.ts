import { describe, expect, it } from 'vitest';
import { useSocketIOStore } from '../useSocketIOStore';

const store = () => useSocketIOStore.getState();

describe('useSocketIOStore message assertion persistence (#936)', () => {
  it('persists the assertion config but not the per-message results', () => {
    const id = store().createConnection();
    store().updateConnectionField(id, 'messageAssertion', { enabled: true, script: 's' });
    const persisted = useSocketIOStore.persist.getOptions().partialize?.(store()) as unknown as {
      connections: Record<string, { messageAssertion?: unknown; events: unknown[] }>;
    };
    expect(persisted.connections[id]?.messageAssertion).toEqual({ enabled: true, script: 's' });
    expect(persisted.connections[id]?.events).toEqual([]);
    store().removeConnection(id);
  });

  it('sanitises a malformed assertion config on rehydrate', () => {
    const onRehydrate = useSocketIOStore.persist.getOptions().onRehydrateStorage?.(store());
    const state = {
      connections: {
        a: { messageAssertion: { enabled: 'yes', script: 3 } },
        b: { messageAssertion: { enabled: true, script: 'ok' } },
      },
    };
    onRehydrate?.(state as never, undefined);
    expect(state.connections.a.messageAssertion).toBeUndefined();
    expect(state.connections.b.messageAssertion).toEqual({ enabled: true, script: 'ok' });
    expect(() => onRehydrate?.(undefined, undefined)).not.toThrow();
  });
});
