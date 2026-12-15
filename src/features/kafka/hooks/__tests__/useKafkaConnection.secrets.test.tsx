import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const handle = { kind: 'handle' as const, id: 'h-pw' };
const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  putSecret: vi.fn(),
  removeSecret: vi.fn(),
  deleteHandle: vi.fn(),
  storeHandle: vi.fn(),
  values: {} as Record<string, string>,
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
// `pw` is a desktop secret: only a handle, no renderer value.
vi.mock('@/lib/shared/streaming/messageVariables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/streaming/messageVariables')>()),
  getActiveStreamingVariableScope: () => ({
    values: mocks.values,
    secretNames: new Set<string>(),
    handleNames: new Set(['pw']),
    secretVariables: { pw: { kind: 'handle', id: 'h-pw' } },
  }),
}));
vi.mock('@/features/kafka/lib/kafkaManager', () => ({
  kafkaManager: { connect: mocks.connect, disconnect: vi.fn() },
  kafkaSecretKey: (connectionId: string, field: string) => `kafka:${connectionId}:${field}`,
}));

import { useKafkaStore } from '../../store/useKafkaStore';
import { useKafkaConnection } from '../useKafkaConnection';

describe('useKafkaConnection with desktop secret variables (#890)', () => {
  beforeEach(() => {
    mocks.connect.mockReset().mockResolvedValue({ ok: true });
    mocks.values = { host: 'broker' };
    mocks.putSecret.mockReset().mockResolvedValue(undefined);
    mocks.removeSecret.mockReset().mockResolvedValue(undefined);
    mocks.deleteHandle.mockReset().mockResolvedValue({ ok: true });
    window.electron = { secrets: { delete: mocks.deleteHandle } } as never;
    useKafkaStore.setState({
      connections: {},
      activeConnectionId: null,
      connectionByTabId: {},
      messageFilter: 'all',
      searchQuery: '',
    });
  });

  async function connectWith(brokers: string[]) {
    const { result } = renderHook(() => useKafkaConnection());
    const id = result.current.connection!.id;
    act(() => {
      result.current.updateConnection(id, { bootstrapBrokers: brokers });
    });
    await act(async () => {
      await result.current.connect();
    });
    return id;
  }

  it('connects with the token kept and its SecretRef passed for main', async () => {
    await connectWith(['{{pw}}.{{host}}:9092']);
    expect(mocks.connect).toHaveBeenCalledWith(
      expect.objectContaining({ bootstrapBrokers: ['{{pw}}.broker:9092'] }),
      { pw: handle }
    );
  });

  it('connects with one argument when no desktop secret is used', async () => {
    await connectWith(['{{host}}:9092']);
    expect(mocks.connect.mock.calls[0]).toHaveLength(1);
  });

  it('refuses to connect when a value smuggles a desktop secret token', async () => {
    mocks.values = { x: '{{pw}}' };
    const id = await connectWith(['{{x}}:9092']);
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(useKafkaStore.getState().connections[id]!.messages[0]).toMatchObject({
      direction: 'system',
      error: expect.stringMatching(/^Not connected: /),
    });
  });
});
