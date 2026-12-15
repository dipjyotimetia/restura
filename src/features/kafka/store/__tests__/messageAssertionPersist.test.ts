import { describe, expect, it } from 'vitest';
import { useKafkaStore } from '../useKafkaStore';

const store = () => useKafkaStore.getState();

describe('useKafkaStore message assertion persistence (#936)', () => {
  it('persists the assertion config but not the per-message results', () => {
    const id = store().createConnection();
    store().updateConnection(id, { messageAssertion: { enabled: true, script: 's' } });
    const persisted = useKafkaStore.persist.getOptions().partialize?.(store()) as unknown as {
      connections: Record<string, { messageAssertion?: unknown; messages: unknown[] }>;
    };
    expect(persisted.connections[id]?.messageAssertion).toEqual({ enabled: true, script: 's' });
    expect(persisted.connections[id]?.messages).toEqual([]);
    store().removeConnection(id);
  });

  it('sanitises a malformed assertion config on rehydrate', () => {
    const onRehydrate = useKafkaStore.persist.getOptions().onRehydrateStorage?.(store());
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
