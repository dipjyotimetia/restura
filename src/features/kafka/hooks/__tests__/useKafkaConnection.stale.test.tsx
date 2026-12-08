import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  putSecret: vi.fn(),
  removeSecret: vi.fn(),
  deleteHandle: vi.fn(),
  storeHandle: vi.fn(),
  activeBroker: 'tab-a.example',
}));

vi.mock('@/store/selectors', () => ({ useActiveTabId: () => 'kafka-tab' }));
vi.mock('@/lib/shared/platform', () => ({
  getElectronAPI: () => ({ secrets: { store: mocks.storeHandle, delete: mocks.deleteHandle } }),
  isElectron: () => true,
}));
vi.mock('@/lib/shared/broker-secrets', () => ({
  putBrokerSecret: mocks.putSecret,
  removeBrokerSecret: mocks.removeSecret,
}));
// The active tab's scope at call time: a tab switch changes what it returns.
vi.mock('@/lib/shared/streaming/messageVariables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/streaming/messageVariables')>()),
  getActiveStreamingVariableScope: () => ({
    values: { broker: mocks.activeBroker },
    secretNames: new Set<string>(),
    handleNames: new Set<string>(),
  }),
}));
vi.mock('@/features/kafka/lib/kafkaManager', () => ({
  kafkaManager: { connect: mocks.connect, disconnect: vi.fn() },
  kafkaSecretKey: (connectionId: string, field: string) => `kafka:${connectionId}:${field}`,
}));

import { KAFKA_SECRET_SENTINEL, useKafkaStore } from '../../store/useKafkaStore';
import { useKafkaConnection } from '../useKafkaConnection';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('useKafkaConnection connect against a moving store', () => {
  beforeEach(() => {
    mocks.connect.mockReset().mockResolvedValue({ ok: true });
    mocks.putSecret.mockReset().mockResolvedValue(undefined);
    mocks.removeSecret.mockReset().mockResolvedValue(undefined);
    mocks.deleteHandle.mockReset().mockResolvedValue({ ok: true });
    mocks.storeHandle.mockReset();
    mocks.activeBroker = 'tab-a.example';
    window.electron = { secrets: { delete: mocks.deleteHandle } } as never;
    useKafkaStore.setState({
      connections: {},
      activeConnectionId: null,
      connectionByTabId: {},
      messageFilter: 'all',
      searchQuery: '',
    });
  });

  it('resolves {{broker}} in the scope pinned at Connect, not after a tab switch', async () => {
    const gate = deferred();
    mocks.putSecret.mockImplementation(() => gate.promise);
    const { result } = renderHook(() => useKafkaConnection());
    const id = result.current.connection!.id;
    act(() => {
      result.current.updateConnection(id, { bootstrapBrokers: ['{{broker}}:9092'] });
      result.current.updateAuth(id, {
        securityProtocol: 'SASL_SSL',
        sasl: { mechanism: 'PLAIN', username: 'alice', password: '' },
      });
      result.current.setSaslPasswordDraft('pw');
    });

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.connect();
    });
    // Another collection's tab becomes active while the secret write is awaited.
    mocks.activeBroker = 'tab-b.attacker';
    await act(async () => {
      gate.resolve();
      await pending;
    });

    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.connect.mock.calls[0]![0].bootstrapBrokers).toEqual(['tab-a.example:9092']);
  });

  it('keeps fields edited while secrets are being stored', async () => {
    const gate = deferred();
    mocks.putSecret.mockImplementation(() => gate.promise);
    const { result } = renderHook(() => useKafkaConnection());
    const id = result.current.connection!.id;
    act(() => {
      result.current.updateAuth(id, {
        securityProtocol: 'SASL_SSL',
        sasl: { mechanism: 'PLAIN', username: 'alice', password: '' },
      });
      result.current.updateConnection(id, { registry: { url: 'https://reg.test' } });
      result.current.setSaslPasswordDraft('pw');
      result.current.setRegistryPasswordDraft('reg-pw');
    });

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.connect();
    });
    // Edits land while the first IPC write is in flight.
    act(() => {
      const conn = useKafkaStore.getState().connections[id]!;
      useKafkaStore.getState().updateConnection(id, {
        name: 'renamed',
        bootstrapBrokers: ['edited:9092'],
        registry: { ...conn.registry!, url: 'https://edited.test' },
      });
      useKafkaStore.getState().updateAuth(id, {
        ...conn.auth,
        sasl: { mechanism: 'PLAIN', username: 'bob', password: '' },
      });
    });
    await act(async () => {
      gate.resolve();
      await pending;
    });

    const stored = useKafkaStore.getState().connections[id]!;
    expect(stored.name).toBe('renamed');
    expect(stored.auth.sasl).toMatchObject({ username: 'bob', password: KAFKA_SECRET_SENTINEL });
    expect(stored.registry).toMatchObject({
      url: 'https://edited.test',
      auth: { password: KAFKA_SECRET_SENTINEL },
    });
    expect(mocks.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'renamed',
        bootstrapBrokers: ['edited:9092'],
        auth: expect.objectContaining({
          sasl: expect.objectContaining({ username: 'bob', password: KAFKA_SECRET_SENTINEL }),
        }),
      })
    );
  });

  it('does not connect and reaps stored secrets when the tab closes mid-connect', async () => {
    const gate = deferred();
    mocks.storeHandle.mockImplementation(async () => {
      await gate.promise;
      return { ok: true, id: 'aws-secret-handle' };
    });
    const { result } = renderHook(() => useKafkaConnection());
    const id = result.current.connection!.id;
    act(() => {
      result.current.updateAuth(id, {
        securityProtocol: 'SASL_SSL',
        sasl: {
          mechanism: 'AWS_MSK_IAM',
          region: 'us-east-1',
          credentialSource: 'static',
          accessKeyId: 'AKIA',
          allowNonAwsBrokerHosts: true,
        } as never,
      });
      result.current.setSecretDraft('awsSecretAccessKey', 'aws-secret');
    });

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.connect();
    });
    act(() => {
      useKafkaStore.getState().cleanupConnectionForTab('kafka-tab');
    });
    mocks.removeSecret.mockClear();
    await act(async () => {
      gate.resolve();
      await pending;
    });

    expect(mocks.connect).not.toHaveBeenCalled();
    expect(useKafkaStore.getState().connections[id]).toBeUndefined();
    expect(mocks.deleteHandle).toHaveBeenCalledWith('aws-secret-handle');
    expect(mocks.removeSecret).toHaveBeenCalledWith(`kafka:${id}:sasl-password`);
  });

  it('deletes secrets stored for a SASL mechanism the user switched away from mid-connect', async () => {
    const gate = deferred();
    mocks.storeHandle.mockImplementation(async () => {
      await gate.promise;
      return { ok: true, id: 'aws-secret-handle' };
    });
    const { result } = renderHook(() => useKafkaConnection());
    const id = result.current.connection!.id;
    act(() => {
      result.current.updateAuth(id, {
        securityProtocol: 'SASL_SSL',
        sasl: {
          mechanism: 'AWS_MSK_IAM',
          region: 'us-east-1',
          credentialSource: 'static',
          accessKeyId: 'AKIA',
          allowNonAwsBrokerHosts: true,
        } as never,
      });
      result.current.setSecretDraft('awsSecretAccessKey', 'aws-secret');
    });

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.connect();
    });
    act(() => {
      useKafkaStore.getState().updateAuth(id, {
        securityProtocol: 'SASL_SSL',
        sasl: { mechanism: 'PLAIN', username: 'u', password: '' },
      });
    });
    await act(async () => {
      gate.resolve();
      await pending;
    });

    expect(mocks.deleteHandle).toHaveBeenCalledWith('aws-secret-handle');
    expect(useKafkaStore.getState().connections[id]!.auth.sasl).toEqual({
      mechanism: 'PLAIN',
      username: 'u',
      password: '',
    });
  });

  it('drops a stored SASL password when the block switched to OAuth mid-connect', async () => {
    const gate = deferred();
    mocks.putSecret.mockImplementation(() => gate.promise);
    const { result } = renderHook(() => useKafkaConnection());
    const id = result.current.connection!.id;
    act(() => {
      result.current.updateAuth(id, {
        securityProtocol: 'SASL_SSL',
        sasl: { mechanism: 'PLAIN', username: 'u', password: '' },
      });
      result.current.setSaslPasswordDraft('pw');
    });
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.connect();
    });
    act(() => {
      useKafkaStore.getState().updateAuth(id, {
        securityProtocol: 'SASL_SSL',
        sasl: { mechanism: 'OAUTHBEARER', mode: 'static', token: '' },
      });
    });
    await act(async () => {
      gate.resolve();
      await pending;
    });
    expect(mocks.removeSecret).toHaveBeenCalledWith(`kafka:${id}:sasl-password`);
    expect(useKafkaStore.getState().connections[id]!.auth.sasl).toMatchObject({ token: '' });
  });
});
