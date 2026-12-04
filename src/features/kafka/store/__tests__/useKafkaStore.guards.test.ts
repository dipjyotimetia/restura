import { beforeEach, describe, expect, it } from 'vitest';
import {
  type KafkaMessageInput,
  migrateKafkaV1ToV2,
  migrateKafkaV2ToV3,
  redactKafkaSasl,
  redactRegistry,
  useKafkaStore,
} from '@/features/kafka/store/useKafkaStore';

function resetStore(): void {
  useKafkaStore.setState({
    connections: {},
    activeConnectionId: null,
    connectionByTabId: {},
    messageFilter: 'all',
    searchQuery: '',
  });
}

const msg = (over: Partial<KafkaMessageInput> = {}): KafkaMessageInput => ({
  direction: 'received',
  topic: 't',
  value: 'v',
  ...over,
});

describe('useKafkaStore unknown-connection guards', () => {
  beforeEach(resetStore);

  it('leaves state untouched when every mutator targets an unknown connection id', () => {
    const id = useKafkaStore.getState().createConnection();
    const before = useKafkaStore.getState().connections;
    const s = useKafkaStore.getState();
    s.updateConnection('ghost', { name: 'x' });
    s.updateAuth('ghost', { securityProtocol: 'SSL' });
    s.updateConsumer('ghost', { status: 'idle' });
    s.updateStatus('ghost', 'connected');
    s.addMessage('ghost', msg());
    s.addMessages('ghost', [msg()]);
    s.addDropped('ghost', 5);
    s.clearMessages('ghost');
    expect(useKafkaStore.getState().connections).toBe(before);
    expect(Object.keys(useKafkaStore.getState().connections)).toEqual([id]);
  });

  it('ignores non-positive dropped counts and accumulates positive ones', () => {
    const id = useKafkaStore.getState().createConnection();
    const s = useKafkaStore.getState();
    s.addDropped(id, 0);
    s.addDropped(id, -3);
    expect(useKafkaStore.getState().connections[id]!.droppedCount ?? 0).toBe(0);
    s.addDropped(id, 4);
    s.addDropped(id, 2);
    expect(useKafkaStore.getState().connections[id]!.droppedCount).toBe(6);
  });

  it('resets droppedCount when the log is cleared', () => {
    const id = useKafkaStore.getState().createConnection();
    useKafkaStore.getState().addDropped(id, 9);
    useKafkaStore.getState().clearMessages(id);
    expect(useKafkaStore.getState().connections[id]!.droppedCount).toBe(0);
  });

  it('updates auth on a known connection', () => {
    const id = useKafkaStore.getState().createConnection();
    useKafkaStore.getState().updateAuth(id, { securityProtocol: 'SSL' });
    expect(useKafkaStore.getState().connections[id]!.auth.securityProtocol).toBe('SSL');
  });

  it('drops paused partitions when the consumer status leaves subscribed', () => {
    const id = useKafkaStore.getState().createConnection();
    const s = useKafkaStore.getState();
    s.updateConsumer(id, {
      status: 'subscribed',
      pausedPartitions: ['t:0'],
    });
    expect(useKafkaStore.getState().connections[id]!.consumer.pausedPartitions).toHaveLength(1);
    s.updateConsumer(id, { groupId: 'g2' });
    expect(useKafkaStore.getState().connections[id]!.consumer.pausedPartitions).toHaveLength(1);
    s.updateConsumer(id, { status: 'idle' });
    expect(useKafkaStore.getState().connections[id]!.consumer.pausedPartitions).toBeUndefined();
  });
});

describe('useKafkaStore tab bookkeeping', () => {
  beforeEach(resetStore);

  it('re-activates the existing connection of a tab when another one is active', () => {
    const id = useKafkaStore.getState().ensureConnectionForTab('tab-1');
    const other = useKafkaStore.getState().createConnection();
    expect(useKafkaStore.getState().activeConnectionId).toBe(other);
    expect(useKafkaStore.getState().ensureConnectionForTab('tab-1')).toBe(id);
    expect(useKafkaStore.getState().activeConnectionId).toBe(id);
  });

  it('creates a fresh connection when the tab maps to a connection that no longer exists', () => {
    const id = useKafkaStore.getState().ensureConnectionForTab('tab-1');
    useKafkaStore.setState({ connections: {} });
    const next = useKafkaStore.getState().ensureConnectionForTab('tab-1');
    expect(next).not.toBe(id);
    expect(useKafkaStore.getState().connectionByTabId['tab-1']).toBe(next);
  });

  it('does nothing when cleaning up a tab that was never bound', () => {
    const id = useKafkaStore.getState().createConnection();
    useKafkaStore.getState().cleanupConnectionForTab('nope');
    expect(useKafkaStore.getState().connections[id]).toBeDefined();
  });

  it('keeps another connection active when a different tab is cleaned up', () => {
    const a = useKafkaStore.getState().ensureConnectionForTab('a');
    const b = useKafkaStore.getState().ensureConnectionForTab('b');
    expect(useKafkaStore.getState().activeConnectionId).toBe(b);
    useKafkaStore.getState().cleanupConnectionForTab('a');
    expect(useKafkaStore.getState().activeConnectionId).toBe(b);
    expect(useKafkaStore.getState().connections[a]).toBeUndefined();
  });

  it('clears the active connection and tab map when the active tab is cleaned up', () => {
    const a = useKafkaStore.getState().ensureConnectionForTab('a');
    useKafkaStore.getState().cleanupConnectionForTab('a');
    expect(useKafkaStore.getState().activeConnectionId).toBeNull();
    expect(useKafkaStore.getState().connectionByTabId).toEqual({});
    expect(useKafkaStore.getState().connections[a]).toBeUndefined();
  });

  it('removeConnection keeps the active id when a non-active connection is removed', () => {
    const a = useKafkaStore.getState().createConnection();
    const b = useKafkaStore.getState().createConnection();
    useKafkaStore.getState().removeConnection(a);
    expect(useKafkaStore.getState().activeConnectionId).toBe(b);
  });

  it('getActiveConnection returns null with no active id and the connection otherwise', () => {
    expect(useKafkaStore.getState().getActiveConnection()).toBeNull();
    const id = useKafkaStore.getState().createConnection();
    expect(useKafkaStore.getState().getActiveConnection()?.id).toBe(id);
    useKafkaStore.setState({ activeConnectionId: 'ghost' });
    expect(useKafkaStore.getState().getActiveConnection()).toBeNull();
  });
});

describe('useKafkaStore filtering', () => {
  beforeEach(resetStore);

  it('returns an empty list for an unknown connection', () => {
    expect(useKafkaStore.getState().getFilteredMessages('ghost')).toEqual([]);
  });

  it('matches the search query against value, key and topic, tolerating records without a key', () => {
    const id = useKafkaStore.getState().createConnection();
    useKafkaStore
      .getState()
      .addMessages(id, [
        msg({ value: 'alpha', topic: 'orders' }),
        msg({ value: 'x', key: 'KEY-9', topic: 'orders' }),
        msg({ value: 'x', topic: 'Payments' }),
        msg({ direction: 'sent', value: 'zzz', topic: 'orders' }),
      ]);
    useKafkaStore.getState().setSearchQuery('alpha');
    expect(
      useKafkaStore
        .getState()
        .getFilteredMessages(id)
        .map((m) => m.value)
    ).toEqual(['alpha']);
    useKafkaStore.getState().setSearchQuery('key-9');
    expect(useKafkaStore.getState().getFilteredMessages(id)).toHaveLength(1);
    useKafkaStore.getState().setSearchQuery('payments');
    expect(useKafkaStore.getState().getFilteredMessages(id)).toHaveLength(1);
    useKafkaStore.getState().setSearchQuery('   ');
    expect(useKafkaStore.getState().getFilteredMessages(id)).toHaveLength(4);
    useKafkaStore.getState().setSearchQuery('');
    useKafkaStore.getState().setMessageFilter('sent');
    expect(
      useKafkaStore
        .getState()
        .getFilteredMessages(id)
        .map((m) => m.value)
    ).toEqual(['zzz']);
  });
});

describe('Kafka migrations and redaction edge cases', () => {
  it('passes non-object and connection-less states through both migrations unchanged', () => {
    for (const migrate of [migrateKafkaV1ToV2, migrateKafkaV2ToV3]) {
      expect(migrate(null)).toBeNull();
      expect(migrate('x')).toBe('x');
      const noConns = { activeConnectionId: null };
      expect(migrate(noConns)).toBe(noConns);
    }
  });

  it('leaves connections that already carry a membership (or have no consumer) alone in v3', () => {
    const withMembership = { id: 'a', consumer: { membership: 'group', groupId: 'g' } };
    const noConsumer = { id: 'b' };
    const out = migrateKafkaV2ToV3({
      connections: { a: withMembership, b: noConsumer },
    }) as { connections: Record<string, unknown> };
    expect(out.connections.a).toBe(withMembership);
    expect(out.connections.b).toBe(noConsumer);
  });

  it('falls back to the map key when a v2 connection has no id, and keeps non-committed modes', () => {
    const out = migrateKafkaV2ToV3({
      connections: {
        abcdef12zz: { consumer: { groupId: 'restura-abcdef12', mode: 'earliest' } },
      },
    }) as { connections: Record<string, { consumer: { membership: string; mode: string } }> };
    expect(out.connections.abcdef12zz!.consumer).toMatchObject({
      membership: 'browse',
      mode: 'earliest',
    });
  });

  it('redacts empty secrets to empty strings and keeps only handle-shaped secrets', () => {
    expect(redactKafkaSasl({ mechanism: 'PLAIN', username: 'u', password: '' })).toEqual({
      mechanism: 'PLAIN',
      username: 'u',
      password: '',
    });
    expect(redactKafkaSasl({ mechanism: 'OAUTHBEARER', token: '' })).toEqual({
      mechanism: 'OAUTHBEARER',
      token: '',
    });
    expect(
      redactKafkaSasl({
        mechanism: 'OAUTHBEARER',
        mode: 'client-credentials',
        tokenEndpoint: 'https://idp/token',
        clientId: 'c',
        clientSecret: 'plaintext' as never,
      })
    ).toEqual({
      mechanism: 'OAUTHBEARER',
      mode: 'client-credentials',
      tokenEndpoint: 'https://idp/token',
      clientId: 'c',
    });
    expect(redactKafkaSasl({ mechanism: 'GSSAPI' })).toEqual({ mechanism: 'GSSAPI' });
    expect(
      redactKafkaSasl({
        mechanism: 'AWS_MSK_IAM',
        region: 'eu-west-1',
        credentialSource: 'static',
        secretAccessKey: { kind: 'handle', id: 'h1', label: 'L' },
        sessionToken: 'plain' as never,
      })
    ).toEqual({
      mechanism: 'AWS_MSK_IAM',
      region: 'eu-west-1',
      credentialSource: 'static',
      secretAccessKey: { kind: 'handle', id: 'h1', label: 'L' },
    });
  });

  it('redacts a registry: sentinel for inline secrets, nothing for an empty token', () => {
    expect(redactRegistry({ url: 'u', authType: 'bearer', bearerToken: '' })).toEqual({
      url: 'u',
      authType: 'bearer',
    });
    expect(redactRegistry({ url: 'u', auth: { password: 'p' } }).auth).toEqual({
      password: '__restura_secret__',
    });
    expect(redactRegistry({ url: 'u', auth: { username: 'me' } }).auth).toEqual({ username: 'me' });
  });
});
