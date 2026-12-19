import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import {
  kafkaBoundSecretHandleId,
  mqttBoundSecretHandleId,
} from '@shared/protocol/broker-secret-id';
import { handleSecret } from '@shared/secrets/secret-ref';
import { describe, expect, it, vi } from 'vitest';
import type { ArazzoDesktopLogin } from '../arazzoBrokerLogins';
import { type ArazzoDesktopBridge, createArazzoDesktopTransport } from '../arazzoDesktopTransport';

type Listener = (...args: unknown[]) => void;

/** A fake preload bridge: records calls and lets a test emit main-side events. */
function fakeBridge() {
  const listeners = new Map<string, Set<Listener>>();
  const events = {
    on: (channel: string, cb: Listener) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(cb);
      listeners.set(channel, set);
    },
    removeListener: (channel: string, cb: Listener) => listeners.get(channel)?.delete(cb),
  };
  const ok = async (): Promise<{ success: boolean; error?: string; status?: number }> => ({
    success: true,
  });
  const bridge = {
    kafka: {
      ...events,
      connect: vi.fn(ok),
      produce: vi.fn(ok),
      subscribe: vi.fn(ok),
      unsubscribe: vi.fn(ok),
      disconnect: vi.fn(ok),
    },
    mqtt: {
      ...events,
      connect: vi.fn(ok),
      publish: vi.fn(ok),
      subscribe: vi.fn(ok),
      disconnect: vi.fn(ok),
    },
    sse: { ...events, connect: vi.fn(ok), disconnect: vi.fn(ok) },
  };
  const emit = (channel: string, payload?: unknown) => {
    for (const cb of listeners.get(channel) ?? []) cb(payload);
  };
  return { bridge, emit, listeners };
}

const target = (over: Partial<ArazzoMessageTarget>): ArazzoMessageTarget => ({
  kind: 'message',
  source: 'events',
  action: 'receive',
  protocol: 'kafka',
  serverName: 'local',
  serverUrl: 'kafka://localhost:9092',
  address: 'orders',
  requiresAuth: false,
  ...over,
});

const signal = () => new AbortController().signal;

function make(
  bridge: ReturnType<typeof fakeBridge>['bridge'],
  id = 'r',
  login?: ArazzoDesktopLogin,
  copy: () => Promise<boolean> = async () => true
) {
  return createArazzoDesktopTransport(
    bridge as unknown as ArazzoDesktopBridge,
    () => id,
    login ? { resolve: () => login, secrets: { copy, remove: async () => undefined } } : undefined
  );
}

describe('desktop Arazzo transport: URL checks', () => {
  it('names the server, or the source when the server is unnamed, in URL errors', async () => {
    const { bridge } = fakeBridge();
    const transport = make(bridge);
    await expect(transport.subscribe(target({ serverUrl: 'not a url' }))).rejects.toThrow(
      'Server local has an invalid URL.'
    );
    await expect(
      transport.subscribe(target({ serverName: undefined, serverUrl: 'not a url' }))
    ).rejects.toThrow('Server events has an invalid URL.');
    await expect(
      transport.subscribe(target({ serverName: undefined, serverUrl: 'http://h:1' }))
    ).rejects.toThrow('Server events uses http:; expected kafka: or kafkas:.');
    await expect(
      transport.subscribe(target({ serverName: undefined, serverUrl: 'kafka://u:p@h:1' }))
    ).rejects.toThrow('Server events carries credentials in its URL; remove them.');
    expect(bridge.kafka.connect).not.toHaveBeenCalled();
  });

  it('uses a random UUID connection id when none is injected', async () => {
    const { bridge } = fakeBridge();
    const transport = createArazzoDesktopTransport(bridge as unknown as ArazzoDesktopBridge);
    await transport.subscribe(
      target({ protocol: 'sse', serverUrl: 'https://api.test', address: '/stream' })
    );
    const [args] = bridge.sse.connect.mock.calls[0] as unknown as [
      { connectionId: string; url: string },
    ];
    expect(args.connectionId).toMatch(/^arazzo-[0-9a-f-]{36}$/);
    // A leading slash in the address is not doubled.
    expect(args.url).toBe('https://api.test/stream');
    await transport.dispose();
  });
});

describe('desktop Arazzo transport: Kafka', () => {
  it('produces with string headers and reuses one producer per server', async () => {
    const { bridge } = fakeBridge();
    const transport = make(bridge, 'p');
    const send = target({ action: 'send', serverName: undefined });
    await transport.send(send, { headers: { k: 'v' }, payload: { a: 1 } });
    await transport.send(send, { headers: {}, payload: 'two' });
    expect(bridge.kafka.connect).toHaveBeenCalledTimes(1);
    expect(bridge.kafka.produce).toHaveBeenNthCalledWith(1, {
      connectionId: 'arazzo-p',
      acks: -1,
      record: {
        topic: 'orders',
        value: { encoding: 'utf8', data: '{"a":1}' },
        headers: [{ key: { encoding: 'utf8', data: 'k' }, value: { encoding: 'utf8', data: 'v' } }],
      },
    });
    await transport.dispose();
  });

  it('reports a failed produce, with a fallback when main gives no reason', async () => {
    const { bridge } = fakeBridge();
    bridge.kafka.produce.mockResolvedValueOnce({ success: false });
    const transport = make(bridge);
    await expect(transport.send(target({}), { headers: {}, payload: 'x' })).rejects.toThrow(
      'Kafka produce to orders failed: unknown error'
    );
    await transport.dispose();
  });

  it('logs in over SASL_SSL with PLAIN when no mechanism is saved', async () => {
    const { bridge } = fakeBridge();
    const transport = make(bridge, 'tls', { username: 'svc', passwordKey: 'saved' });
    await transport.subscribe(target({ serverUrl: 'kafkas://broker.test:9093' }));
    expect(bridge.kafka.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: {
          securityProtocol: 'SASL_SSL',
          sasl: {
            mechanism: 'PLAIN',
            username: 'svc',
            password: handleSecret(kafkaBoundSecretHandleId('arazzo-tls', 'sasl-password')),
          },
          tls: {},
        },
      })
    );
    await transport.dispose();
  });

  it('sends an OAUTHBEARER token handle and checks the login against the server first', async () => {
    const { bridge } = fakeBridge();
    const transport = make(bridge, 'o', {
      mechanism: 'OAUTHBEARER',
      passwordKey: 'saved',
      tls: { caPath: '/ca.pem' },
    });
    await transport.subscribe(target({ serverUrl: 'kafkas://broker.test:9093' }));
    expect(bridge.kafka.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: {
          securityProtocol: 'SASL_SSL',
          sasl: {
            mechanism: 'OAUTHBEARER',
            token: handleSecret(kafkaBoundSecretHandleId('arazzo-o', 'oauth-token')),
          },
          tls: { caPath: '/ca.pem' },
        },
      })
    );
    bridge.kafka.connect.mockClear();
    // TLS files on a plain kafka: server are refused before any IPC.
    await expect(transport.subscribe(target({}))).rejects.toThrow(
      'Broker login for events: TLS files need a kafkas: server URL'
    );
    expect(bridge.kafka.connect).not.toHaveBeenCalled();
    await transport.dispose();
  });

  it('fails when the saved password is gone from main', async () => {
    const { bridge } = fakeBridge();
    const transport = make(
      bridge,
      'x',
      { username: 'svc', passwordKey: 'gone' },
      async () => false
    );
    await expect(transport.subscribe(target({}))).rejects.toThrow(
      'The saved broker password is missing; enter it again in Broker logins.'
    );
    expect(bridge.kafka.connect).not.toHaveBeenCalled();
    await transport.dispose();
  });

  it('decodes tombstones and value-less records as null, and reports errors without a message and a closed consumer', async () => {
    const { bridge, emit } = fakeBridge();
    const transport = make(bridge, 'k');
    const first = await transport.subscribe(target({}));
    emit('kafka:message:arazzo-k', { tombstone: true, value: 'ignored' });
    await expect(first.next(() => true, 1000, signal())).resolves.toEqual({
      headers: {},
      payload: null,
    });
    emit('kafka:message:arazzo-k', { headers: { key: 'k1' } });
    await expect(first.next(() => true, 1000, signal())).resolves.toEqual({
      headers: { key: 'k1' },
      payload: null,
    });
    emit('kafka:error:arazzo-k', undefined);
    await expect(first.next(() => true, 1000, signal())).rejects.toThrow(
      'Kafka consumer for orders failed: error'
    );
    await transport.dispose();

    const other = make(bridge, 'c');
    const second = await other.subscribe(target({}));
    emit('kafka:consumer-closed:arazzo-c');
    await expect(second.next(() => true, 1000, signal())).rejects.toThrow(
      'Kafka consumer for orders closed.'
    );
    await other.dispose();
  });

  it('closes the connection when the subscribe is refused', async () => {
    const { bridge } = fakeBridge();
    bridge.kafka.subscribe.mockResolvedValueOnce({ success: false, error: 'no topic' });
    const transport = make(bridge, 'ks');
    await expect(transport.subscribe(target({}))).rejects.toThrow(
      'Kafka subscribe to orders failed: no topic'
    );
    expect(bridge.kafka.unsubscribe).toHaveBeenCalledWith({ connectionId: 'arazzo-ks' });
    expect(bridge.kafka.disconnect).toHaveBeenCalledWith({ connectionId: 'arazzo-ks' });
  });
});

describe('desktop Arazzo transport: MQTT', () => {
  const mqtt = (over: Partial<ArazzoMessageTarget> = {}) =>
    target({ protocol: 'mqtt', serverUrl: 'mqtt://localhost:1883', address: 'dev/1', ...over });

  it('publishes without user properties when the message has no headers', async () => {
    const { bridge } = fakeBridge();
    const transport = make(bridge, 'm');
    await transport.send(mqtt(), { headers: {}, payload: 'hi' });
    expect(bridge.mqtt.publish).toHaveBeenCalledWith({
      connectionId: 'arazzo-m',
      topic: 'dev/1',
      payload: 'hi',
      qos: 1,
      retain: false,
    });
    expect(bridge.mqtt.connect).toHaveBeenCalledWith(
      expect.not.objectContaining({ username: expect.anything() })
    );
    await transport.dispose();
  });

  it('connects with a user name but no password when none is stored', async () => {
    const { bridge } = fakeBridge();
    const transport = make(bridge, 'u', { username: 'device' });
    await transport.send(mqtt(), { headers: {}, payload: 1 });
    const [args] = bridge.mqtt.connect.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(args.username).toBe('device');
    expect(args).not.toHaveProperty('password');
    await transport.dispose();
  });

  it('sends a client certificate with its passphrase handle on mqtts:', async () => {
    const { bridge } = fakeBridge();
    const transport = make(bridge, 't', {
      tls: { certPath: '/c.pem', keyPath: '/k.pem' },
      tlsPassphraseKey: 'saved',
    });
    await transport.send(mqtt({ serverUrl: 'mqtts://broker.test:8883' }), {
      headers: {},
      payload: 1,
    });
    expect(bridge.mqtt.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        brokerUrl: 'mqtts://broker.test:8883',
        tls: {
          certPath: '/c.pem',
          keyPath: '/k.pem',
          passphrase: handleSecret(mqttBoundSecretHandleId('arazzo-t', 'tls-passphrase')),
        },
      })
    );
    await transport.dispose();
  });

  it('receives messages, flattening user properties and decoding base64', async () => {
    const { bridge, emit } = fakeBridge();
    const transport = make(bridge, 's');
    const subscription = await transport.subscribe(mqtt());
    expect(bridge.mqtt.subscribe).toHaveBeenCalledWith({
      connectionId: 'arazzo-s',
      topicFilter: 'dev/1',
      qos: 1,
    });
    emit('mqtt:message:arazzo-s', {
      payload: btoa('{"t":21}'),
      payloadEncoding: 'base64',
      userProperties: { trace: 'abc', tags: ['a', 'b'] },
    });
    await expect(subscription.next(() => true, 1000, signal())).resolves.toEqual({
      headers: { trace: 'abc', tags: 'a, b' },
      payload: { t: 21 },
    });
    emit('mqtt:message:arazzo-s', { payload: 'plain' });
    await expect(subscription.next(() => true, 1000, signal())).resolves.toEqual({
      headers: {},
      payload: 'plain',
    });
    emit('mqtt:close:arazzo-s');
    await expect(subscription.next(() => true, 1000, signal())).rejects.toThrow(
      'MQTT connection for dev/1 closed.'
    );
    await transport.dispose();
    expect(bridge.mqtt.disconnect).toHaveBeenCalledWith({ connectionId: 'arazzo-s' });
  });

  it('closes the connection when the subscribe is refused', async () => {
    const { bridge } = fakeBridge();
    bridge.mqtt.subscribe.mockResolvedValueOnce({ success: false, error: 'not authorized' });
    const transport = make(bridge, 'ms');
    await expect(transport.subscribe(mqtt())).rejects.toThrow(
      'MQTT subscribe to dev/1 failed: not authorized'
    );
    expect(bridge.mqtt.disconnect).toHaveBeenCalledWith({ connectionId: 'arazzo-ms' });
  });

  it('closes a subscription that completes after the run ended', async () => {
    const { bridge } = fakeBridge();
    let subscribed: (() => void) | undefined;
    bridge.mqtt.subscribe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          subscribed = () => resolve({ success: true });
        })
    );
    const transport = make(bridge, 'late');
    const pending = transport.subscribe(mqtt());
    await vi.waitFor(() => expect(subscribed).toBeDefined());
    await transport.dispose();
    subscribed?.();
    await expect(pending).rejects.toThrow('The workflow run has ended.');
    expect(bridge.mqtt.disconnect).toHaveBeenCalledWith({ connectionId: 'arazzo-late' });
  });
});

describe('desktop Arazzo transport: SSE', () => {
  const sse = target({ protocol: 'sse', serverUrl: 'https://api.test/', address: 'events' });

  it('labels unnamed events as message and reports why the stream closed', async () => {
    const { bridge, emit } = fakeBridge();
    const transport = make(bridge, 'e');
    const subscription = await transport.subscribe(sse);
    emit('sse:event:arazzo-e', { event: '', data: 'hello' });
    await expect(subscription.next(() => true, 1000, signal())).resolves.toEqual({
      headers: { event: 'message' },
      payload: 'hello',
    });
    emit('sse:close:arazzo-e', { reason: 'server went away' });
    await expect(subscription.next(() => true, 1000, signal())).rejects.toThrow(
      'SSE stream https://api.test/events closed: server went away.'
    );
    await transport.dispose();
  });

  it('reports a close without a reason', async () => {
    const { bridge, emit } = fakeBridge();
    const transport = make(bridge, 'n');
    const subscription = await transport.subscribe(sse);
    emit('sse:close:arazzo-n');
    await expect(subscription.next(() => true, 1000, signal())).rejects.toThrow(
      'SSE stream https://api.test/events closed.'
    );
    await transport.dispose();
  });

  it('reports a refused connect by its error, or by its HTTP status', async () => {
    const { bridge } = fakeBridge();
    bridge.sse.connect
      .mockResolvedValueOnce({ success: false, error: 'blocked' })
      .mockResolvedValueOnce({ success: false, status: 404 })
      .mockResolvedValueOnce({ success: false });
    const transport = make(bridge, 'f');
    await expect(transport.subscribe(sse)).rejects.toThrow(
      'SSE connect to https://api.test/events failed: blocked'
    );
    await expect(transport.subscribe(sse)).rejects.toThrow('failed: HTTP 404');
    await expect(transport.subscribe(sse)).rejects.toThrow('failed: unknown error');
    expect(bridge.sse.disconnect).toHaveBeenCalledTimes(3);
  });
});
