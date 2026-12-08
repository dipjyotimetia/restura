import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kafkaManager, kafkaSecretKey } from '@/features/kafka/lib/kafkaManager';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { brokerSecretHandleId } from '@/lib/shared/broker-secrets';
import { MAX_MESSAGES_PER_CONNECTION } from '@/lib/shared/message-cap';
import { KAFKA_CHANNEL, kafkaChannel } from '../../../../../electron/shared/kafka-channels';
import {
  createFakeElectronStore,
  createFakeSecretsApi,
} from '../../../../../tests/helpers/fakeSecretsApi';
import { KAFKA_FLUSH_INTERVAL_MS } from '../consumedMessageBuffer';

type AnyFn = ReturnType<typeof vi.fn>;

function installElectronMock() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const kafka = {
    connect: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    produce: vi.fn() as AnyFn,
    subscribe: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    unsubscribe: vi.fn() as AnyFn,
    disconnect: vi.fn() as AnyFn,
    on: (channel: string, callback: (...args: unknown[]) => void) => {
      const callbacks = listeners.get(channel) ?? [];
      callbacks.push(callback);
      listeners.set(channel, callbacks);
    },
    removeListener: vi.fn(),
    removeAllListeners: (channel: string) => listeners.delete(channel),
  };
  const secrets = createFakeSecretsApi();
  const electronStore = createFakeElectronStore();
  Object.defineProperty(window, 'electron', {
    value: {
      isElectron: true,
      kafka,
      fs: { readFile: vi.fn(async () => ({ success: true, content: '' })) },
      secrets: secrets.api,
      store: electronStore.api,
    },
    configurable: true,
  });
  return {
    kafka,
    secrets,
    handlerCount: (channel: string) => listeners.get(channel)?.length ?? 0,
    emit: (channel: string, payload: unknown) => {
      for (const listener of listeners.get(channel) ?? []) listener(payload);
    },
  };
}

function resetStore(): void {
  useKafkaStore.setState({
    connections: {},
    activeConnectionId: null,
    connectionByTabId: {},
    messageFilter: 'all',
    searchQuery: '',
  });
}

const lastMessage = (id: string) => {
  const msgs = useKafkaStore.getState().connections[id]!.messages;
  return msgs[msgs.length - 1]!;
};

afterEach(() => {
  Reflect.deleteProperty(window, 'electron');
});

describe('kafkaManager connect attempts (T-1)', () => {
  beforeEach(() => resetStore());

  it('ignores a stale connect failure that lands after a newer connect started', async () => {
    const { kafka, handlerCount } = installElectronMock();
    const id = useKafkaStore.getState().createConnection();

    let failFirst: (v: { success: false; error: string }) => void = () => {};
    kafka.connect.mockImplementationOnce(
      () => new Promise((resolve) => (failFirst = resolve as typeof failFirst))
    );
    const first = kafkaManager.connect(useKafkaStore.getState().connections[id]!);
    await vi.waitFor(() => expect(kafka.connect).toHaveBeenCalledTimes(1));

    let resolveSecond: (v: { success: true }) => void = () => {};
    kafka.connect.mockImplementationOnce(
      () => new Promise((resolve) => (resolveSecond = resolve as typeof resolveSecond))
    );
    const second = kafkaManager.connect(useKafkaStore.getState().connections[id]!);
    await vi.waitFor(() => expect(kafka.connect).toHaveBeenCalledTimes(2));
    const lifecycleHandlers = handlerCount(kafkaChannel(KAFKA_CHANNEL.CLOSE, id));

    failFirst({ success: false, error: 'boom' });
    await expect(first).resolves.toMatchObject({ ok: false });

    expect(useKafkaStore.getState().connections[id]!.status).toBe('connecting');
    expect(useKafkaStore.getState().connections[id]!.messages.some((m) => m.error === 'boom')).toBe(
      false
    );
    expect(handlerCount(kafkaChannel(KAFKA_CHANNEL.CLOSE, id))).toBe(lifecycleHandlers);
    expect(lifecycleHandlers).toBeGreaterThan(0);

    resolveSecond({ success: true });
    await expect(second).resolves.toEqual({ ok: true });
    expect(useKafkaStore.getState().connections[id]!.status).toBe('connected');
  });
});

describe('kafkaManager IPC rejections (T-2, T-10)', () => {
  beforeEach(() => resetStore());

  it('maps a rejected produce to an error row', async () => {
    const { kafka } = installElectronMock();
    const id = useKafkaStore.getState().createConnection();
    kafka.produce.mockRejectedValueOnce(new Error('ipc down'));

    const res = await kafkaManager.produce({
      connectionId: id,
      topic: 't',
      value: 'v',
      acks: -1,
    });

    expect(res).toEqual({ ok: false, error: 'ipc down' });
    expect(lastMessage(id).error).toBe('ipc down');
  });

  it('marks the consumer as error when subscribe rejects', async () => {
    const { kafka } = installElectronMock();
    const id = useKafkaStore.getState().createConnection();
    kafka.subscribe.mockRejectedValueOnce(new Error('ipc down'));

    const res = await kafkaManager.subscribe({
      connectionId: id,
      groupId: 'g',
      topics: ['t'],
      fromBeginning: false,
    });

    expect(res).toEqual({ ok: false, error: 'ipc down' });
    expect(useKafkaStore.getState().connections[id]!.consumer.status).toBe('error');
  });

  it('still unbinds and reports disconnected when the disconnect IPC rejects', async () => {
    const { kafka } = installElectronMock();
    const id = useKafkaStore.getState().createConnection();
    useKafkaStore.getState().updateStatus(id, 'connected');
    kafka.disconnect.mockRejectedValueOnce(new Error('ipc down'));

    await expect(kafkaManager.disconnect(id)).rejects.toThrow('ipc down');

    expect(useKafkaStore.getState().connections[id]!.status).toBe('disconnected');
    expect(useKafkaStore.getState().connections[id]!.consumer.status).toBe('idle');
  });

  it('counts records the inbound buffer drops in droppedCount', async () => {
    vi.useFakeTimers();
    try {
      const { kafka, emit } = installElectronMock();
      const id = useKafkaStore.getState().createConnection();
      await kafkaManager.subscribe({
        connectionId: id,
        groupId: 'g',
        topics: ['t'],
        fromBeginning: false,
      });
      expect(kafka.subscribe).toHaveBeenCalled();

      const total = MAX_MESSAGES_PER_CONNECTION + 50;
      for (let i = 0; i < total; i++) {
        emit(kafkaChannel(KAFKA_CHANNEL.MESSAGE, id), {
          topic: 't',
          partition: 0,
          offset: String(i),
          value: 'v',
        });
      }
      vi.advanceTimersByTime(KAFKA_FLUSH_INTERVAL_MS + 10);

      const conn = useKafkaStore.getState().connections[id]!;
      expect(conn.messages.length).toBeLessThanOrEqual(MAX_MESSAGES_PER_CONNECTION + 2);
      expect((conn.droppedCount ?? 0) + conn.messages.length).toBeGreaterThanOrEqual(total);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('kafkaManager inbound buffer ordering', () => {
  beforeEach(() => resetStore());

  it('flushes buffered records before a sent/system row is appended', async () => {
    vi.useFakeTimers();
    try {
      const { emit } = installElectronMock();
      const id = useKafkaStore.getState().createConnection();
      await kafkaManager.subscribe({
        connectionId: id,
        groupId: 'g',
        topics: ['t'],
        fromBeginning: false,
      });
      useKafkaStore.getState().clearMessages(id);
      emit(kafkaChannel(KAFKA_CHANNEL.MESSAGE, id), {
        topic: 't',
        partition: 0,
        offset: '0',
        value: 'first',
      });
      useKafkaStore.getState().addMessage(id, { direction: 'system', topic: '', value: 'second' });
      expect(useKafkaStore.getState().connections[id]!.messages.map((m) => m.value)).toEqual([
        'first',
        'second',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Kafka broker secret lifetime (T-6)', () => {
  beforeEach(() => resetStore());

  it('deletes every credential handle when the connection is removed', async () => {
    const { secrets } = installElectronMock();
    const id = useKafkaStore.getState().createConnection();
    const deleteSpy = vi.spyOn(secrets.api, 'delete');

    useKafkaStore.getState().removeConnection(id);
    await Promise.resolve();

    const deleted = deleteSpy.mock.calls.map((c) => c[0]);
    for (const field of [
      'sasl-password',
      'oauth-token',
      'tls-passphrase',
      'registry-password',
      'registry-token',
    ] as const) {
      expect(deleted).toContain(brokerSecretHandleId(kafkaSecretKey(id, field)));
    }
  });

  it('also deletes SASL handles (OAuth client secret) when the tab is cleaned up', async () => {
    const { secrets } = installElectronMock();
    const id = useKafkaStore.getState().ensureConnectionForTab('tab-1');
    useKafkaStore.getState().updateAuth(id, {
      securityProtocol: 'SASL_SSL',
      sasl: {
        mechanism: 'OAUTHBEARER',
        mode: 'client-credentials',
        tokenEndpoint: 'https://idp.example/token',
        clientId: 'c',
        clientSecret: { kind: 'handle', id: 'handle-oauth-1' },
      },
    });
    const deleteSpy = vi.spyOn(secrets.api, 'delete');

    useKafkaStore.getState().cleanupConnectionForTab('tab-1');
    await Promise.resolve();

    expect(deleteSpy.mock.calls.map((c) => c[0])).toContain('handle-oauth-1');
    expect(useKafkaStore.getState().connections[id]).toBeUndefined();
  });
});
