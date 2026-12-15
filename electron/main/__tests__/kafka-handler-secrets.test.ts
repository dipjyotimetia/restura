// @vitest-environment node
// Desktop secret variables in Kafka connects, produces and events (#890).
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockHandle = vi.hoisted(() => vi.fn());
const mockEmitTo = vi.hoisted(() => vi.fn());
const mockBrokersSafe = vi.hoisted(() => vi.fn());
const KEYCHAIN: Record<string, string> = {
  'h-host': 'kafka-secret.example',
  'h-user': 'svc-user',
  'h-tok': 'tok"s3cret',
};

vi.mock('electron', () => ({
  ipcMain: { handle: mockHandle, removeHandler: vi.fn() },
  webContents: { fromId: vi.fn(() => undefined) },
}));
vi.mock('../ipc/ipc-utils', () => ({
  emitTo: mockEmitTo,
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));
vi.mock('../security/kafka-broker-guard', () => ({
  assertKafkaBrokersSafe: mockBrokersSafe,
  assertRegistryUrlSafe: vi.fn(),
}));
vi.mock('../security/broker-dns-guard', () => ({
  assertKafkaBrokerHostsResolveSafe: vi.fn(async () => undefined),
}));
vi.mock('../security/secret-handle-store', () => ({
  describeSecretHandle: (id: string) => (KEYCHAIN[id] ? { id, scope: 'kafka' } : undefined),
  resolveSecretHandle: (id: string) => KEYCHAIN[id],
  unwrapSecretValueMain: (v: unknown): string | undefined => {
    if (typeof v === 'string') return v;
    const ref = v as { kind?: string; id?: string } | undefined;
    return ref?.kind === 'handle' && ref.id ? KEYCHAIN[ref.id] : undefined;
  },
}));
vi.mock('../security/external-secret-providers', () => ({
  desktopExternalSecretResolver: { resolve: vi.fn() },
}));

import type * as KafkaLib from '@platformatic/kafka';
import { IPC } from '../../shared/channels';
import {
  __setKafkaForTests,
  registerKafkaHandlerIPC,
  stopKafkaCleanup,
} from '../handlers/kafka-handler';
import { setExecutionPolicy } from '../security/execution-policy';

class FakeProducer {
  static instances: FakeProducer[] = [];
  options: { bootstrapBrokers: string[]; sasl?: Record<string, unknown> };
  send = vi.fn(async (_o: { messages: Array<Record<string, unknown>> }) => ({
    offsets: [{ topic: 'x', partition: 0, offset: 1n }],
  }));
  metadata = vi.fn(async () => new Map());
  close = vi.fn(async () => {});
  constructor(options: FakeProducer['options']) {
    this.options = options;
    FakeProducer.instances.push(this);
  }
}
class FakeAdmin {
  listTopics = vi.fn(async () => ['orders-kafka-secret.example', 'payments']);
  close = vi.fn(async () => {});
}
class FakeConsumerStream extends EventEmitter {
  pause = vi.fn(() => this);
  resume = vi.fn(() => this);
  close = vi.fn(async () => {
    this.emit('close');
  });
  offsetsToFetch = new Map<string, bigint>();
  read = vi.fn(() => null);
}
class FakeConsumer extends EventEmitter {
  static instances: FakeConsumer[] = [];
  stream = new FakeConsumerStream();
  assignments = [{ topic: 'orders', partitions: [0] }];
  consume = vi.fn(async () => this.stream);
  close = vi.fn(async () => {});
  startLagMonitoring = vi.fn();
  constructor() {
    super();
    FakeConsumer.instances.push(this);
  }
}
const fakeKafkaLib = {
  Producer: FakeProducer,
  Admin: FakeAdmin,
  Consumer: FakeConsumer,
  MessagesStreamModes: { LATEST: 'LATEST', EARLIEST: 'EARLIEST', COMMITTED: 'COMMITTED' },
  MessagesStreamFallbackModes: { LATEST: 'LATEST', EARLIEST: 'EARLIEST', FAIL: 'FAIL' },
  GroupProtocols: { CLASSIC: 'classic', CONSUMER: 'consumer' },
  ListOffsetTimestamps: { EARLIEST: -2n, LATEST: -1n },
} as unknown as typeof KafkaLib;

type Res = { success: boolean; error?: string } & Record<string, unknown>;
const handlerFor = (channel: string) =>
  mockHandle.mock.calls.find((c) => c[0] === channel)?.[1] as (
    e: unknown,
    p: unknown
  ) => Promise<Res>;

let nextSenderId = 7000;
function makeEvent() {
  const id = nextSenderId++;
  return {
    sender: { id, isDestroyed: () => false, once: vi.fn() },
    senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
  };
}

const host = { kind: 'handle', id: 'h-host' };
const user = { kind: 'handle', id: 'h-user' };
const tok = { kind: 'handle', id: 'h-tok' };
const sasl = (username: string) => ({
  securityProtocol: 'SASL_SSL',
  sasl: { mechanism: 'PLAIN', username, password: 'pw' },
});
const connect = (event: unknown, extra: Record<string, unknown> = {}) =>
  handlerFor(IPC.kafka.connect)(event, {
    connectionId: 'c1',
    clientId: 'restura-test',
    bootstrapBrokers: ['{{host}}:9092'],
    auth: sasl('{{user}}'),
    secretVariables: { host, user },
    ...extra,
  });
const utf8 = (data: string) => ({ encoding: 'utf8', data });
const emitted = () => JSON.stringify(mockEmitTo.mock.calls);

describe('kafka-handler desktop secret variables (#890)', () => {
  beforeEach(() => {
    mockHandle.mockClear();
    mockEmitTo.mockClear();
    mockBrokersSafe.mockReset();
    FakeProducer.instances.length = 0;
    FakeConsumer.instances.length = 0;
    setExecutionPolicy({
      security: { allowLocalhost: true, allowPrivateIPs: true },
      proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
      timeout: 30_000,
      tls: { verifySsl: true, serverCipherOrder: false },
      certificates: { clientCertificates: [], caCertificates: [] },
    });
    __setKafkaForTests(fakeKafkaLib);
    registerKafkaHandlerIPC(vi.fn());
  });
  afterEach(async () => {
    await stopKafkaCleanup();
    __setKafkaForTests(undefined);
  });

  it('substitutes brokers and the SASL username before the guard and the client', async () => {
    const res = await connect(makeEvent());
    expect(res).toEqual({ success: true });
    expect(mockBrokersSafe.mock.calls[0]![0]).toEqual(['kafka-secret.example:9092']);
    const options = FakeProducer.instances[0]!.options;
    expect(options.bootstrapBrokers).toEqual(['kafka-secret.example:9092']);
    expect(options.sasl).toMatchObject({ username: 'svc-user', password: 'pw' });
  });

  it('accepts the template only for named secret variables', async () => {
    await expect(connect(makeEvent(), { secretVariables: { user } })).rejects.toThrow(
      /bootstrapBrokers/
    );
    expect(FakeProducer.instances).toHaveLength(0);
  });

  it('re-validates the substituted config and redacts the value from the error', async () => {
    KEYCHAIN['h-bad'] = 'bad host!';
    const res = await connect(makeEvent(), {
      bootstrapBrokers: ['{{host}}:9092'],
      secretVariables: { host: { kind: 'handle', id: 'h-bad' }, user },
    });
    expect(res.success).toBe(false);
    expect(res.error).not.toContain('bad host!');
    expect(FakeProducer.instances).toHaveLength(0);
  });

  it('names the variable, never a value, when a handle cannot be resolved', async () => {
    const res = await connect(makeEvent(), {
      secretVariables: { host: { kind: 'handle', id: 'h-gone' }, user },
    });
    expect(res.success).toBe(false);
    expect(res.error).toContain('host');
    expect(FakeProducer.instances).toHaveLength(0);
  });

  it('redacts secret values from errors the broker returns', async () => {
    mockBrokersSafe.mockImplementationOnce((brokers: string[]) => {
      throw new Error(`blocked ${brokers.join(',')}`);
    });
    const res = await connect(makeEvent());
    expect(res.success).toBe(false);
    expect(res.error).not.toContain('kafka-secret.example');
  });

  it('substitutes a produce JSON-aware and acks with the template topic', async () => {
    const event = makeEvent();
    await connect(event, { secretVariables: { host, user } });
    const res = await handlerFor(IPC.kafka.produce)(event, {
      connectionId: 'c1',
      acks: 1,
      record: {
        topic: 'orders-{{host}}',
        key: utf8('k-{{tok}}'),
        value: utf8('{"t":"{{tok}}"}'),
        headers: [{ key: utf8('x-{{user}}'), value: utf8('{{tok}}') }],
      },
      secretVariables: { host, user, tok },
      secretJson: { value: true },
    });
    expect(res.success).toBe(true);
    const sent = FakeProducer.instances[0]!.send.mock.calls[0]![0].messages[0]!;
    expect(sent.topic).toBe('orders-kafka-secret.example');
    expect(String(sent.key)).toBe('k-tok"s3cret');
    expect(String(sent.value)).toBe('{"t":"tok\\"s3cret"}');
    const headers = sent.headers as Map<Buffer, Buffer>;
    expect([...headers].map(([k, v]) => [String(k), String(v)])).toEqual([
      ['x-svc-user', 'tok"s3cret'],
    ]);
    expect((res.ack as { topic: string }).topic).toBe('orders-{{host}}');
  });

  it('redacts consumed records, admin results and status events', async () => {
    const event = makeEvent();
    await connect(event);
    const listed = await handlerFor(IPC.kafka.listTopics)(event, { connectionId: 'c1' });
    expect(JSON.stringify(listed)).not.toContain('kafka-secret.example');

    await handlerFor(IPC.kafka.subscribe)(event, {
      connectionId: 'c1',
      groupId: 'g',
      topics: ['orders'],
      mode: 'latest',
    });
    FakeConsumer.instances[0]!.stream.emit('data', {
      topic: 'orders',
      partition: 0,
      offset: 4n,
      key: Buffer.from('svc-user'),
      value: Buffer.from('host=kafka-secret.example'),
      headers: new Map([[Buffer.from('who'), Buffer.from('svc-user')]]),
      timestamp: 1n,
      metadata: {},
      commit: vi.fn(async () => {}),
    });
    await vi.waitFor(() => {
      expect(mockEmitTo.mock.calls.some((c) => c[1] === 'kafka:message:c1')).toBe(true);
    });
    expect(emitted()).not.toContain('kafka-secret.example');
    expect(emitted()).not.toContain('svc-user');
    expect(emitted()).not.toContain(Buffer.from('svc-user').toString('base64'));
  });
});
