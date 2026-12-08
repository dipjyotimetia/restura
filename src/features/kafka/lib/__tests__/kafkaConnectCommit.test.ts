import { beforeEach, describe, expect, it, vi } from 'vitest';

const removeBrokerSecret = vi.fn(() => Promise.resolve());
vi.mock('@/lib/shared/broker-secrets', () => ({
  putBrokerSecret: vi.fn(() => Promise.resolve()),
  removeBrokerSecret: (...args: unknown[]) => removeBrokerSecret(...(args as [])),
}));

import { createKafkaConnectCommit } from '@/features/kafka/lib/kafkaConnectCommit';
import {
  KAFKA_SECRET_SENTINEL,
  type KafkaAuth,
  useKafkaStore,
} from '@/features/kafka/store/useKafkaStore';

function setup(auth?: Partial<KafkaAuth>) {
  useKafkaStore.setState({ connections: {}, activeConnectionId: null });
  const id = useKafkaStore.getState().createConnection({ name: 'k' });
  if (auth) {
    const conn = useKafkaStore.getState().connections[id]!;
    useKafkaStore.getState().updateAuth(id, { ...conn.auth, ...auth });
  }
  const updateAuth = vi.fn();
  const updateConnection = vi.fn();
  const commit = createKafkaConnectCommit({
    id,
    name: 'k',
    reportError: vi.fn(),
    updateAuth,
    updateConnection,
  });
  return { id, commit, updateAuth, updateConnection };
}

describe('createKafkaConnectCommit', () => {
  beforeEach(() => {
    removeBrokerSecret.mockClear();
  });

  it('commitAuth does nothing once the connection is gone', () => {
    const { id, commit, updateAuth } = setup();
    commit.queueSaslSentinel('sasl-password');
    useKafkaStore.getState().removeConnection(id);
    commit.commitAuth();
    expect(updateAuth).not.toHaveBeenCalled();
  });

  it('abandons a queued sentinel when the connection has no SASL block', () => {
    const { commit, updateAuth } = setup({ sasl: undefined });
    commit.queueSaslSentinel('oauth-token');
    commit.commitAuth();
    // The just-stored secret is dropped and nothing on the connection changes.
    expect(removeBrokerSecret).toHaveBeenCalledTimes(1);
    expect(updateAuth).not.toHaveBeenCalled();
  });

  it('abandons an OAuth sentinel after the mechanism switched to a password one', () => {
    const { commit, updateAuth } = setup({
      sasl: { mechanism: 'PLAIN', username: 'u', password: '' },
    });
    commit.queueSaslSentinel('oauth-token');
    commit.commitAuth();
    expect(removeBrokerSecret).toHaveBeenCalledTimes(1);
    expect(updateAuth).not.toHaveBeenCalled();
  });

  it('applies a password sentinel and the TLS passphrase sentinel together', () => {
    const { id, commit, updateAuth } = setup({
      sasl: { mechanism: 'PLAIN', username: 'u', password: 'typed' },
    });
    commit.queueSaslSentinel('sasl-password');
    commit.markTlsStored();
    commit.commitAuth();
    expect(updateAuth).toHaveBeenCalledWith(
      id,
      expect.objectContaining({
        sasl: { mechanism: 'PLAIN', username: 'u', password: KAFKA_SECRET_SENTINEL },
        tls: expect.objectContaining({ passphrase: KAFKA_SECRET_SENTINEL }),
      })
    );
    expect(removeBrokerSecret).not.toHaveBeenCalled();
  });

  it('commitRegistryEdit waits until the connection has a registry', () => {
    const { id, commit, updateConnection } = setup();
    commit.commitRegistryEdit((r) => ({ ...r, url: 'https://a' }));
    expect(updateConnection).not.toHaveBeenCalled();

    useKafkaStore.getState().updateConnection(id, { registry: { url: 'https://r' } });
    commit.commitRegistryEdit((r) => ({ ...r, authType: 'bearer' }));
    // Both queued edits land on the current registry.
    expect(updateConnection).toHaveBeenCalledWith(id, {
      registry: { url: 'https://a', authType: 'bearer' },
    });
  });
});
