// @vitest-environment node
// Desktop secret variables in MQTT connects, publishes and requests (#890).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockHandle = vi.hoisted(() => vi.fn());
const mockEmitTo = vi.hoisted(() => vi.fn());
const mockBrokerSafe = vi.hoisted(() => vi.fn());
const mockResolveBroker = vi.hoisted(() =>
  vi.fn(async (brokerUrl: string) => {
    const u = new URL(brokerUrl);
    return { host: u.hostname, ip: '203.0.113.7', port: Number(u.port) || 1883, family: 4 };
  })
);
const KEYCHAIN: Record<string, string> = {
  'h-host': 'secret-broker.example',
  'h-user': 'svc-user',
  'h-tok': 'tok-s3cret',
  'h-wild': 'a/#',
};

vi.mock('electron', () => ({
  ipcMain: { handle: mockHandle, removeHandler: vi.fn() },
  webContents: { fromId: vi.fn(() => undefined) },
}));
vi.mock('../ipc/ipc-utils', () => ({
  emitTo: mockEmitTo,
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));
vi.mock('../security/mqtt-broker-guard', () => ({ assertMqttBrokerSafe: mockBrokerSafe }));
vi.mock('../security/broker-dns-guard', () => ({ resolveMqttBrokerAddress: mockResolveBroker }));
vi.mock('../security/secret-handle-store', () => ({
  describeSecretHandle: (id: string) => (KEYCHAIN[id] ? { id } : undefined),
  unwrapSecretValueMain: (v: unknown): string | undefined => {
    const ref = v as { kind?: string; id?: string } | undefined;
    return ref?.kind === 'handle' && ref.id ? KEYCHAIN[ref.id] : undefined;
  },
}));
vi.mock('../security/external-secret-providers', () => ({
  desktopExternalSecretResolver: { resolve: vi.fn() },
}));

import type * as MqttLib from 'mqtt';
import { IPC } from '../../shared/channels';
import {
  __setMqttForTests,
  registerMqttHandlerIPC,
  stopMqttCleanup,
} from '../handlers/mqtt-handler';
import { setExecutionPolicy } from '../security/execution-policy';

type Cb = (...args: unknown[]) => void;
class FakeMqttClient {
  static instances: FakeMqttClient[] = [];
  url: string;
  options: Record<string, unknown>;
  connected = true;
  private listeners = new Map<string, Cb[]>();
  publish = vi.fn((_topic: string, _payload: unknown, _opts: unknown, cb?: Cb) => {
    cb?.(null, { messageId: 7 });
    return this;
  });
  subscribe = vi.fn((topic: string, opts: { qos: number }, cb?: Cb) => {
    cb?.(null, [{ topic, qos: opts.qos }]);
    return this;
  });
  unsubscribe = vi.fn((_topic: string, cb?: Cb) => {
    cb?.(null);
    return this;
  });
  end = vi.fn((_force?: boolean, _opts?: unknown, cb?: () => void) => {
    cb?.();
    return this;
  });
  removeAllListeners = vi.fn(() => this);
  constructor(url: string, options: Record<string, unknown>) {
    this.url = url;
    this.options = options;
    FakeMqttClient.instances.push(this);
  }
  on(evt: string, cb: Cb): this {
    this.listeners.set(evt, [...(this.listeners.get(evt) ?? []), cb]);
    return this;
  }
  fire(evt: string, ...args: unknown[]): void {
    for (const cb of this.listeners.get(evt) ?? []) cb(...args);
  }
}
const fakeMqttLib = {
  connect: vi.fn(
    (url: string, options: Record<string, unknown>) => new FakeMqttClient(url, options)
  ),
} as unknown as typeof MqttLib;

type Result = { success: boolean; error?: string } & Record<string, unknown>;
const handlerFor = (channel: string) =>
  mockHandle.mock.calls.find((c) => c[0] === channel)?.[1] as (
    e: unknown,
    p: unknown
  ) => Promise<Result>;

let nextSenderId = 7000;
function makeEvent() {
  const id = nextSenderId++;
  return {
    senderId: id,
    event: {
      sender: { id, isDestroyed: () => false, once: vi.fn() },
      senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
    },
  };
}

const ref = (id: string) => ({ kind: 'handle' as const, id });
const SECRETS = { host: ref('h-host'), user: ref('h-user'), tok: ref('h-tok') };
const connectCfg = (extra: Record<string, unknown> = {}) => ({
  connectionId: 'c1',
  brokerUrl: 'mqtt://{{host}}:1883',
  protocolVersion: 5 as const,
  clientId: 'dev-{{tok}}',
  keepalive: 60,
  cleanStart: true,
  autoReconnect: false,
  username: '{{user}}',
  lwt: { topic: 'wills/{{tok}}', payload: 'gone {{tok}}', qos: 1 as const, retain: false },
  secretVariables: SECRETS,
  ...extra,
});
const emitted = () => JSON.stringify(mockEmitTo.mock.calls);

describe('mqtt-handler desktop secret variables (#890)', () => {
  beforeEach(() => {
    mockHandle.mockClear();
    mockEmitTo.mockClear();
    mockBrokerSafe.mockReset();
    mockResolveBroker.mockClear();
    FakeMqttClient.instances.length = 0;
    setExecutionPolicy({
      security: { allowLocalhost: true, allowPrivateIPs: true },
      proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
      timeout: 30_000,
      tls: { verifySsl: true, serverCipherOrder: false },
      certificates: { clientCertificates: [], caCertificates: [] },
    });
    __setMqttForTests(fakeMqttLib);
    registerMqttHandlerIPC();
  });
  afterEach(async () => {
    await stopMqttCleanup();
    __setMqttForTests(undefined);
  });

  async function connect(extra: Record<string, unknown> = {}) {
    const { event, senderId } = makeEvent();
    const result = await handlerFor(IPC.mqtt.connect)(event, connectCfg(extra));
    return { event, senderId, result, client: FakeMqttClient.instances.at(-1) };
  }

  it('substitutes the broker URL, username, client id and Will before the guard and the dial', async () => {
    const { result, client } = await connect();
    expect(result).toEqual({ success: true });
    expect(mockBrokerSafe).toHaveBeenCalledWith(
      'mqtt://secret-broker.example:1883',
      expect.anything()
    );
    expect(mockResolveBroker).toHaveBeenCalledWith(
      'mqtt://secret-broker.example:1883',
      expect.anything()
    );
    expect(client?.url).toBe('mqtt://secret-broker.example:1883');
    expect(client?.options).toMatchObject({ username: 'svc-user', clientId: 'dev-tok-s3cret' });
    const will = client?.options.will as { topic: string; payload: Buffer };
    expect(will.topic).toBe('wills/tok-s3cret');
    expect(will.payload.toString()).toBe('gone tok-s3cret');
  });

  it('leaves a base64 Will payload alone', async () => {
    const { client } = await connect({
      lwt: {
        topic: 't',
        payload: Buffer.from('{{tok}}').toString('base64'),
        payloadEncoding: 'base64',
        qos: 0,
        retain: false,
      },
    });
    expect((client?.options.will as { payload: Buffer }).payload.toString()).toBe('{{tok}}');
  });

  it('redacts the guard error and names an unavailable variable, never its value', async () => {
    mockBrokerSafe.mockImplementationOnce((url: string) => {
      throw new Error(`Broker ${url} is not allowed`);
    });
    const refused = await connect();
    expect(refused.result).toEqual({
      success: false,
      error: 'Broker mqtt://[redacted]:1883 is not allowed',
    });

    const missing = await connect({ secretVariables: { ...SECRETS, gone: ref('h-missing') } });
    expect(missing.result.success).toBe(false);
    expect(missing.result.error).toMatch(/^Secret variable unavailable: .*gone/);
    expect(FakeMqttClient.instances).toHaveLength(0);
  });

  it('validates the substituted connect again (a value cannot add a wildcard)', async () => {
    const { result } = await connect({
      lwt: { topic: 'wills/{{wild}}', payload: '', qos: 0, retain: false },
      secretVariables: { ...SECRETS, wild: ref('h-wild') },
    });
    expect(result).toEqual({
      success: false,
      error: 'Publish topic must not contain wildcards (+ or #)',
    });
    expect(FakeMqttClient.instances).toHaveLength(0);
  });

  it('redacts inbound messages, status events and client errors', async () => {
    const { client } = await connect();
    client?.fire('connect', {
      sessionPresent: false,
      properties: { assignedClientIdentifier: 'dev-tok-s3cret', reasonString: 'hi svc-user' },
    });
    client?.fire('message', 'echo/tok-s3cret', Buffer.from('tok-s3cret!'), {
      qos: 0,
      properties: {
        userProperties: { 'k-tok-s3cret': 'svc-user' },
        correlationData: Buffer.from([0xff, 0x00]),
        contentType: 'x/tok-s3cret',
      },
    });
    client?.fire(
      'message',
      'bin',
      Buffer.concat([Buffer.from([0xff]), Buffer.from('tok-s3cret')]),
      { qos: 0 }
    );
    client?.fire('error', new Error('auth failed for svc-user'));
    const text = emitted();
    expect(text).not.toContain('tok-s3cret');
    expect(text).not.toContain('svc-user');
    const binary = mockEmitTo.mock.calls.find(
      (c) => (c[2] as { topic?: string })?.topic === 'bin'
    )?.[2] as {
      payload: string;
    };
    expect(Buffer.from(binary.payload, 'base64').toString('latin1')).toContain('[redacted]');
    expect(text).toContain('auth failed for [redacted]');
  });

  it('substitutes a publish, scrubs its echo and acknowledges the template topic', async () => {
    const { event, client } = await connect({ secretVariables: SECRETS });
    const result = await handlerFor(IPC.mqtt.publish)(event, {
      connectionId: 'c1',
      topic: 'cmd/{{tok}}',
      payload: 'pw={{tok}}',
      qos: 1,
      retain: false,
      userProperties: { '{{user}}': ['{{tok}}', 'x'] },
      contentType: 'text/{{user}}',
      secretVariables: { tok: SECRETS.tok, user: SECRETS.user },
    });
    expect(result).toMatchObject({ success: true, ack: { topic: 'cmd/{{tok}}', packetId: 7 } });
    const [topic, payload, opts] = client?.publish.mock.calls.at(-1) as [
      string,
      Buffer,
      { properties: Record<string, unknown> },
    ];
    expect(topic).toBe('cmd/tok-s3cret');
    expect(payload.toString()).toBe('pw=tok-s3cret');
    expect(opts.properties).toMatchObject({
      userProperties: { 'svc-user': ['tok-s3cret', 'x'] },
      contentType: 'text/svc-user',
    });
  });

  it('keeps publish order while a secret resolves and redacts a failed publish', async () => {
    const { event, client } = await connect({
      secretVariables: undefined,
      brokerUrl: 'mqtt://plain.example:1883',
      clientId: 'p',
      username: undefined,
      lwt: undefined,
    });
    const publish = handlerFor(IPC.mqtt.publish);
    const base = { connectionId: 'c1', payload: '', qos: 0, retain: false };
    const first = publish(event, {
      ...base,
      topic: 'a/{{tok}}',
      secretVariables: { tok: SECRETS.tok },
    });
    const second = publish(event, { ...base, topic: 'b' });
    await Promise.all([first, second]);
    expect(client?.publish.mock.calls.map((c) => c[0])).toEqual(['a/tok-s3cret', 'b']);

    client?.publish.mockImplementationOnce((_t: string, _p: unknown, _o: unknown, cb?: Cb) => {
      cb?.(new Error('rejected a/tok-s3cret'));
      return client;
    });
    const failed = await publish(event, {
      ...base,
      topic: 'a/{{tok}}',
      secretVariables: { tok: SECRETS.tok },
    });
    expect(failed).toEqual({ success: false, error: 'rejected a/[redacted]' });

    const gone = await publish(event, {
      ...base,
      topic: 'a/{{x}}',
      secretVariables: { x: ref('h-missing') },
    });
    expect(gone.success).toBe(false);
    expect(gone.error).toMatch(/^Secret variable unavailable/);
    const wild = await publish(event, {
      ...base,
      topic: 'a/{{w}}',
      secretVariables: { w: ref('h-wild') },
    });
    expect(wild).toEqual({
      success: false,
      error: 'Publish topic must not contain wildcards (+ or #)',
    });
  });

  it('refuses a publish when the connection went away while its secret resolved', async () => {
    const { event } = await connect();
    const pending = handlerFor(IPC.mqtt.publish)(event, {
      connectionId: 'c1',
      topic: 't/{{tok}}',
      payload: '',
      qos: 0,
      retain: false,
      secretVariables: { tok: SECRETS.tok },
    });
    await handlerFor(IPC.mqtt.disconnect)(event, { connectionId: 'c1' });
    expect(await pending).toEqual({ success: false, error: 'Not connected' });
  });

  it('substitutes a request and redacts its outcome', async () => {
    const { event, client } = await connect();
    const requestId = '6f1d1c1e-8f7a-4a51-9a51-0f3e8f3c2a11';
    const pending = handlerFor(IPC.mqtt.request)(event, {
      connectionId: 'c1',
      requestId,
      topic: 'rpc/{{tok}}',
      payload: '{{tok}}',
      qos: 0,
      retain: false,
      responseTopic: 'resp/{{tok}}',
      correlationData: 'id-1',
      timeoutMs: 5_000,
      secretVariables: { tok: SECRETS.tok },
    });
    await vi.waitFor(() => expect(client?.publish).toHaveBeenCalled());
    const [topic, payload] = client?.publish.mock.calls.at(-1) as unknown as [string, Buffer];
    expect(topic).toBe('rpc/tok-s3cret');
    expect(payload.toString()).toBe('tok-s3cret');
    client?.fire('message', 'resp/tok-s3cret', Buffer.from('ok tok-s3cret'), {
      qos: 0,
      properties: { correlationData: Buffer.from('id-1') },
    });
    const result = await pending;
    expect(result.success).toBe(true);
    expect(JSON.stringify(result)).not.toContain('tok-s3cret');
    expect(result.responseTopic).toBe('resp/[redacted]');
  });
});
