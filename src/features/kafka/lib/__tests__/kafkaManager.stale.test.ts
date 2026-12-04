import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kafkaManager, kafkaSecretKey } from '@/features/kafka/lib/kafkaManager';
import { KAFKA_SECRET_SENTINEL, useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { brokerSecretHandleId } from '@/lib/shared/broker-secrets';
import {
  createFakeElectronStore,
  createFakeSecretsApi,
} from '../../../../../tests/helpers/fakeSecretsApi';

type AnyFn = ReturnType<typeof vi.fn>;

function installElectron() {
  const kafka = {
    connect: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    produce: vi.fn() as AnyFn,
    subscribe: vi.fn(async (_input: unknown) => ({ success: true })) as AnyFn,
    unsubscribe: vi.fn() as AnyFn,
    disconnect: vi.fn(async () => ({ success: true })) as AnyFn,
    on: vi.fn(),
    removeListener: vi.fn(),
    removeAllListeners: vi.fn(),
  };
  const secrets = createFakeSecretsApi();
  const store = createFakeElectronStore();
  Object.defineProperty(window, 'electron', {
    value: {
      isElectron: true,
      kafka,
      fs: { readFile: vi.fn(async () => ({ success: true, content: '' })) },
      secrets: secrets.api,
      store: store.api,
    },
    configurable: true,
  });
  return { kafka, secrets };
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

function baseConnection() {
  const id = useKafkaStore.getState().createConnection();
  return useKafkaStore.getState().connections[id]!;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  Reflect.deleteProperty(window, 'electron');
});

describe('kafkaManager auth resolution shapes', () => {
  beforeEach(resetStore);

  it('sends a stored static OAuth token as a broker-secret handle and forwards extensions', async () => {
    const { kafka, secrets } = installElectron();
    const base = baseConnection();
    secrets.records.set(brokerSecretHandleId(kafkaSecretKey(base.id, 'oauth-token')), {
      value: 'tok',
    });
    await kafkaManager.connect({
      ...base,
      auth: {
        securityProtocol: 'SASL_SSL',
        sasl: {
          mechanism: 'OAUTHBEARER',
          token: KAFKA_SECRET_SENTINEL,
          extensions: { traceId: 'x' },
        },
      },
    });
    const sent = kafka.connect.mock.calls[0]![0] as {
      auth: { sasl: { token: unknown; extensions: unknown } };
    };
    expect(sent.auth.sasl.token).toMatchObject({ kind: 'handle' });
    expect(sent.auth.sasl.extensions).toEqual({ traceId: 'x' });
    expect(JSON.stringify(sent)).not.toContain('"tok"');
  });

  it('fails with the re-enter message when a sentinel static OAuth token was never stored', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    const result = await kafkaManager.connect({
      ...base,
      auth: {
        securityProtocol: 'SASL_SSL',
        sasl: { mechanism: 'OAUTHBEARER', token: KAFKA_SECRET_SENTINEL },
      },
    });
    expect(result).toEqual({
      ok: false,
      error: 'Missing SASL credentials or TLS material — re-enter credentials.',
    });
    expect(kafka.connect).not.toHaveBeenCalled();
  });

  it('trims client-credentials OAuth fields and forwards scope and extensions', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    await kafkaManager.connect({
      ...base,
      auth: {
        securityProtocol: 'SASL_SSL',
        sasl: {
          mechanism: 'OAUTHBEARER',
          mode: 'client-credentials',
          tokenEndpoint: '  https://idp/token ',
          clientId: ' cid ',
          clientSecret: { kind: 'handle', id: 'h-1' },
          scope: ' read ',
          extensions: { a: 'b' },
        },
      },
    });
    expect(kafka.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({
          sasl: expect.objectContaining({
            mode: 'client-credentials',
            tokenEndpoint: 'https://idp/token',
            clientId: 'cid',
            scope: 'read',
            extensions: { a: 'b' },
          }),
        }),
      })
    );
  });

  it('omits a blank client-credentials scope', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    await kafkaManager.connect({
      ...base,
      auth: {
        securityProtocol: 'SASL_SSL',
        sasl: {
          mechanism: 'OAUTHBEARER',
          mode: 'client-credentials',
          tokenEndpoint: 'https://idp/token',
          clientId: 'cid',
          clientSecret: { kind: 'handle', id: 'h-1' },
          scope: '   ',
        },
      },
    });
    const sasl = (kafka.connect.mock.calls[0]![0] as { auth: { sasl: object } }).auth.sasl;
    expect(sasl).not.toHaveProperty('scope');
    expect(sasl).not.toHaveProperty('extensions');
  });

  it('forwards an AWS static session token and omits it when absent', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    const msk = (sessionToken?: { kind: 'handle'; id: string }) => ({
      ...base,
      auth: {
        securityProtocol: 'SASL_SSL' as const,
        sasl: {
          mechanism: 'AWS_MSK_IAM' as const,
          region: 'eu-west-1',
          credentialSource: 'static' as const,
          accessKeyId: 'AKIA',
          secretAccessKey: { kind: 'handle' as const, id: 'sk' },
          ...(sessionToken ? { sessionToken } : {}),
        },
      },
    });
    await kafkaManager.connect(msk({ kind: 'handle', id: 'st' }));
    await kafkaManager.connect(msk());
    const creds = (i: number) =>
      (
        kafka.connect.mock.calls[i]![0] as {
          auth: { sasl: { credentials: Record<string, unknown> } };
        }
      ).auth.sasl.credentials;
    expect(creds(0)).toHaveProperty('sessionToken', { kind: 'handle', id: 'st' });
    expect(creds(1)).not.toHaveProperty('sessionToken');
  });

  it('keeps TLS entries that are not configured out of the IPC payload', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    await kafkaManager.connect({
      ...base,
      auth: { securityProtocol: 'SSL', tls: { caPath: '/ca' } },
    });
    expect((kafka.connect.mock.calls[0]![0] as { auth: { tls: unknown } }).auth.tls).toEqual({
      caPath: '/ca',
    });
  });
});

describe('kafkaManager extra auth and bridge edge cases', () => {
  beforeEach(resetStore);

  it('omits extensions from a static OAuth token that has none', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    await kafkaManager.connect({
      ...base,
      auth: { securityProtocol: 'SASL_SSL', sasl: { mechanism: 'OAUTHBEARER', token: 'inline' } },
    });
    const sasl = (kafka.connect.mock.calls[0]![0] as { auth: { sasl: object } }).auth.sasl;
    expect(sasl).toEqual({ mechanism: 'OAUTHBEARER', token: 'inline' });
  });

  it('sends only the configured TLS file paths (client cert without a CA)', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    await kafkaManager.connect({
      ...base,
      auth: { securityProtocol: 'SSL', tls: { certPath: '/c', keyPath: '/k' } },
    });
    expect((kafka.connect.mock.calls[0]![0] as { auth: { tls: unknown } }).auth.tls).toEqual({
      certPath: '/c',
      keyPath: '/k',
    });
  });

  it('reports a generic credentials error when the secret lookup throws a non-Error', async () => {
    const { secrets } = installElectron();
    secrets.api.describe.mockRejectedValueOnce('boom');
    const base = baseConnection();
    const result = await kafkaManager.connect({
      ...base,
      registry: { url: 'http://reg', authType: 'bearer', bearerToken: KAFKA_SECRET_SENTINEL },
    });
    expect(result).toEqual({ ok: false, error: 'Failed to resolve Kafka credentials' });
    expect(useKafkaStore.getState().connections[base.id]!.status).toBe('disconnected');
  });

  it('defaults an unknown connection subscribed without fromBeginning to the latest offset', async () => {
    const { kafka } = installElectron();
    await kafkaManager.subscribe({
      connectionId: 'ghost',
      groupId: 'g',
      topics: ['t'],
      fromBeginning: false,
    });
    expect(kafka.subscribe).toHaveBeenCalledWith(expect.objectContaining({ mode: 'latest' }));
  });

  it('refuses connect, produce and subscribe when the bridge vanishes after the Electron check', async () => {
    const vanishing = () => {
      let reads = 0;
      Object.defineProperty(window, 'electron', {
        configurable: true,
        get: () => (reads++ === 0 ? { isElectron: true } : null),
      });
    };
    const base = baseConnection();
    const unavailable = { ok: false, error: 'Electron API unavailable.' };
    vanishing();
    await expect(kafkaManager.connect(base)).resolves.toEqual(unavailable);
    vanishing();
    await expect(
      kafkaManager.produce({ connectionId: base.id, topic: 't', value: 'v', acks: 1 })
    ).resolves.toEqual(unavailable);
    vanishing();
    await expect(
      kafkaManager.subscribe({
        connectionId: base.id,
        groupId: 'g',
        topics: ['t'],
        fromBeginning: false,
      })
    ).resolves.toEqual(unavailable);
  });
});

describe('kafkaManager stale attempts', () => {
  beforeEach(resetStore);

  it('drops the credential-resolution failure of a connect that was superseded', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    const bad = { ...base, registry: { url: 'http://reg', authType: 'bearer', bearerToken: '' } };
    const first = kafkaManager.connect(bad as typeof base);
    const second = kafkaManager.connect(base);
    await expect(first).resolves.toEqual({
      ok: false,
      error: 'Connection attempt was superseded.',
    });
    await expect(second).resolves.toEqual({ ok: true });
    expect(kafka.connect).toHaveBeenCalledTimes(1);
    expect(useKafkaStore.getState().connections[base.id]!.messages.some((m) => m.error)).toBe(
      false
    );
  });

  it('drops a resolved-credential connect that was superseded before reaching main', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    const first = kafkaManager.connect(base);
    const second = kafkaManager.connect(base);
    await expect(first).resolves.toEqual({
      ok: false,
      error: 'Connection attempt was superseded.',
    });
    await expect(second).resolves.toEqual({ ok: true });
    expect(kafka.connect).toHaveBeenCalledTimes(1);
  });

  it('drops a rejected connect IPC when a newer attempt has taken over', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    const slow = deferred<{ success: boolean }>();
    kafka.connect.mockImplementationOnce(() => slow.promise);
    const first = kafkaManager.connect(base);
    await vi.waitFor(() => expect(kafka.connect).toHaveBeenCalledTimes(1));
    const second = kafkaManager.connect(base);
    await vi.waitFor(() => expect(kafka.connect).toHaveBeenCalledTimes(2));
    slow.reject(new Error('late boom'));
    await expect(first).resolves.toEqual({
      ok: false,
      error: 'Connection attempt was superseded.',
    });
    await expect(second).resolves.toEqual({ ok: true });
    expect(useKafkaStore.getState().connections[base.id]!.status).toBe('connected');
    expect(
      useKafkaStore.getState().connections[base.id]!.messages.some((m) => m.error === 'late boom')
    ).toBe(false);
  });

  it('ignores a subscribe result that lands after the connection was disconnected', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    const slow = deferred<{ success: boolean }>();
    kafka.subscribe.mockImplementationOnce(() => slow.promise);
    const sub = kafkaManager.subscribe({
      connectionId: base.id,
      groupId: 'g',
      topics: ['t'],
      fromBeginning: false,
    });
    await vi.waitFor(() => expect(kafka.subscribe).toHaveBeenCalledTimes(1));
    await kafkaManager.disconnect(base.id);
    slow.resolve({ success: true });
    await expect(sub).resolves.toEqual({ ok: false, error: 'Subscribe attempt was superseded.' });
    expect(useKafkaStore.getState().connections[base.id]!.consumer.status).toBe('idle');
  });
});

describe('kafkaManager non-Error rejections and fallbacks', () => {
  beforeEach(resetStore);

  it('uses generic messages when produce and subscribe reject with non-Errors', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    kafka.produce.mockRejectedValueOnce('nope');
    await expect(
      kafkaManager.produce({ connectionId: base.id, topic: 't', value: 'v', acks: 1 })
    ).resolves.toEqual({ ok: false, error: 'Produce failed' });
    kafka.subscribe.mockRejectedValueOnce('nope');
    await expect(
      kafkaManager.subscribe({
        connectionId: base.id,
        groupId: 'g',
        topics: ['t'],
        fromBeginning: false,
      })
    ).resolves.toEqual({ ok: false, error: 'Subscribe failed' });
  });

  it('uses a generic message when unsubscribe fails without detail', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    kafka.unsubscribe.mockResolvedValueOnce({ success: false });
    await kafkaManager.unsubscribe(base.id);
    const last = useKafkaStore.getState().connections[base.id]!.messages.at(-1)!;
    expect(last.error).toBe('Unsubscribe failed');
  });

  it('subscribes an unknown connection with defaults (no consumer state to inherit)', async () => {
    const { kafka } = installElectron();
    await kafkaManager.subscribe({
      connectionId: 'ghost',
      groupId: 'g',
      topics: ['t'],
      fromBeginning: true,
    });
    expect(kafka.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'earliest',
        fallbackMode: 'latest',
        commitPolicy: 'auto',
        isolation: 'read-uncommitted',
        groupProtocol: 'classic',
      })
    );
  });

  it('prefers an explicit subscribe mode, then the consumer mode, then fromBeginning', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    useKafkaStore.getState().updateConsumer(base.id, { membership: 'group', mode: 'manual' });
    const params = { connectionId: base.id, groupId: 'g', topics: ['t'], fromBeginning: false };
    await kafkaManager.subscribe({ ...params, mode: 'timestamp' });
    expect(kafka.subscribe).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: 'timestamp' })
    );
    await kafkaManager.subscribe(params);
    expect(kafka.subscribe).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'manual' }));
  });

  it('forwards every configured consumer tuning knob to main in group mode', async () => {
    const { kafka } = installElectron();
    const base = baseConnection();
    useKafkaStore.getState().updateConsumer(base.id, {
      membership: 'group',
      fallbackMode: 'fail',
      commitPolicy: 'manual',
      isolation: 'read-committed',
      groupProtocol: 'consumer',
      groupInstanceId: 'inst',
      groupRemoteAssignor: 'uniform',
      sessionTimeoutMs: 10,
      rebalanceTimeoutMs: 11,
      heartbeatIntervalMs: 12,
      autoCommitIntervalMs: 13,
      minBytes: 0,
      maxBytes: 14,
      maxBytesPerPartition: 15,
      maxWaitTimeMs: 0,
      highWaterMark: 16,
    });
    await kafkaManager.subscribe({
      connectionId: base.id,
      groupId: 'g',
      topics: ['t'],
      fromBeginning: false,
      offsets: [{ topic: 't', partition: 0, offset: '5' }],
      timestamp: '2024-01-01T00:00:00Z',
    });
    expect(kafka.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({
        fallbackMode: 'fail',
        commitPolicy: 'manual',
        isolation: 'read-committed',
        groupProtocol: 'consumer',
        groupInstanceId: 'inst',
        groupRemoteAssignor: 'uniform',
        sessionTimeoutMs: 10,
        rebalanceTimeoutMs: 11,
        heartbeatIntervalMs: 12,
        autoCommitIntervalMs: 13,
        minBytes: 0,
        maxBytes: 14,
        maxBytesPerPartition: 15,
        maxWaitTimeMs: 0,
        highWaterMark: 16,
        offsets: [{ topic: 't', partition: 0, offset: '5' }],
        timestamp: '2024-01-01T00:00:00Z',
      })
    );
  });
});
