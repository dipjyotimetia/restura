import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { executeArazzoWorkflow } from '@shared/arazzo/executor';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import {
  kafkaBoundSecretHandleId,
  mqttBoundSecretHandleId,
} from '@shared/protocol/broker-secret-id';
import { handleSecret } from '@shared/secrets/secret-ref';
import { describe, expect, it, vi } from 'vitest';
import { createRendererArazzoDispatcher } from '../../hooks/useArazzoWorkflowExecution';
import { desktopLoginResolver } from '../arazzoBrokerLogins';
import { type ArazzoDesktopBridge, createArazzoDesktopTransport } from '../arazzoDesktopTransport';
import { parseArazzoImport } from '../arazzoIO';

vi.mock('@/features/registry/registry', () => ({ protocolRegistry: { get: () => undefined } }));

const FIXTURES = join(__dirname, '../../../../../shared/arazzo/__tests__/fixtures');
const file = (name: string) => ({ name, text: readFileSync(join(FIXTURES, name), 'utf8') });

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
  const ok = async () => ({ success: true });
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
  const emit = (channel: string, payload: unknown) => {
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

describe('desktop Arazzo transport', () => {
  it('runs HTTP → Kafka receive → MQTT send over the Electron clients', async () => {
    const { bridge, emit } = fakeBridge();
    let ids = 0;
    const transport = createArazzoDesktopTransport(
      bridge as unknown as ArazzoDesktopBridge,
      () => `${++ids}`
    );
    const imported = parseArazzoImport(
      [
        file('cross-protocol.arazzo.yaml'),
        file('shop.openapi.yaml'),
        file('shop-events.asyncapi.yaml'),
      ],
      'c'
    );
    if (!imported.ok) throw new Error(imported.error);
    const runHttp = vi.fn(async () => {
      // The order service publishes its event once the order exists; the
      // browse consumer was armed at workflow start, so it sees it.
      queueMicrotask(() => {
        emit('kafka:message:arazzo-1', {
          value: '{"orderId":"other","status":"CREATED","total":1}',
          headers: { 'x-order-id': 'other' },
        });
        emit('kafka:message:arazzo-1', {
          value: btoa('{"orderId":"o-1","status":"CREATED","total":42}'),
          valueEncoding: 'base64',
          headers: {},
        });
      });
      return {
        status: 201,
        headers: { 'content-type': 'application/json' },
        body: '{"orderId":"o-1"}',
      };
    });
    const result = await executeArazzoWorkflow({
      document: imported.stored.document,
      sources: imported.stored.sources,
      workflowId: 'orderToShipment',
      inputs: { sku: 'S' },
      dispatcher: createRendererArazzoDispatcher(runHttp as never, transport),
    });
    await transport.dispose();

    expect(result.status).toBe('success');
    expect(result.outputs).toEqual({ orderId: 'o-1', total: 42 });
    expect(bridge.kafka.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'arazzo-1',
        bootstrapBrokers: ['localhost:9092'],
        auth: { securityProtocol: 'PLAINTEXT' },
      })
    );
    expect(bridge.kafka.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ membership: 'browse', mode: 'latest' })
    );
    expect(bridge.mqtt.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: expect.any(String),
        payload: JSON.stringify({ orderId: 'o-1', sku: 'S', total: 42 }),
        userProperties: { 'x-order-id': 'o-1' },
      })
    );
    // Every per-run connection is closed.
    expect(bridge.kafka.disconnect).toHaveBeenCalledWith({ connectionId: 'arazzo-1' });
    expect(bridge.mqtt.disconnect).toHaveBeenCalledWith({ connectionId: 'arazzo-2' });
  });

  it('refuses broker URLs with credentials or the wrong scheme', async () => {
    const { bridge } = fakeBridge();
    const transport = createArazzoDesktopTransport(bridge as unknown as ArazzoDesktopBridge);
    await expect(
      transport.subscribe(target({ serverUrl: 'kafka://user:pw@localhost:9092' }))
    ).rejects.toThrow('credentials');
    await expect(
      transport.send(target({ protocol: 'mqtt', serverUrl: 'http://localhost:1883' }), {
        headers: {},
        payload: 'x',
      })
    ).rejects.toThrow('expected mqtt: or mqtts:');
    expect(bridge.kafka.connect).not.toHaveBeenCalled();
    expect(bridge.mqtt.connect).not.toHaveBeenCalled();
  });

  it('uses TLS for kafkas:// and surfaces a failed connect and consumer errors', async () => {
    const { bridge, emit } = fakeBridge();
    const transport = createArazzoDesktopTransport(
      bridge as unknown as ArazzoDesktopBridge,
      () => 'x'
    );
    bridge.kafka.connect.mockResolvedValueOnce({
      success: false,
      error: 'blocked: private address',
    } as never);
    await expect(
      transport.subscribe(target({ serverUrl: 'kafkas://broker.test:9093' }))
    ).rejects.toThrow('blocked: private address');
    expect(bridge.kafka.connect).toHaveBeenCalledWith(
      expect.objectContaining({ auth: { securityProtocol: 'SSL', tls: {} } })
    );
    expect(bridge.kafka.disconnect).toHaveBeenCalledWith({ connectionId: 'arazzo-x' });

    const subscription = await transport.subscribe(target({}));
    emit('kafka:error:arazzo-x', { message: 'fetch failed' });
    await expect(subscription.next(() => true, 1000, new AbortController().signal)).rejects.toThrow(
      'fetch failed'
    );
    await transport.dispose();
  });

  it('receives SSE events and refuses to send to SSE', async () => {
    const { bridge, emit } = fakeBridge();
    const transport = createArazzoDesktopTransport(
      bridge as unknown as ArazzoDesktopBridge,
      () => 's'
    );
    const sse = target({ protocol: 'sse', serverUrl: 'https://api.test/', address: 'events' });
    const subscription = await transport.subscribe(sse);
    expect(bridge.sse.connect).toHaveBeenCalledWith({
      connectionId: 'arazzo-s',
      url: 'https://api.test/events',
    });
    emit('sse:event:arazzo-s', { event: 'order', data: '{"id":1}' });
    await expect(
      subscription.next(() => true, 1000, new AbortController().signal)
    ).resolves.toEqual({ headers: { event: 'order' }, payload: { id: 1 } });
    await expect(transport.send(sse, { headers: {}, payload: 1 })).rejects.toThrow('receive-only');
    await transport.dispose();
    expect(bridge.sse.disconnect).toHaveBeenCalledWith({ connectionId: 'arazzo-s' });
    await expect(transport.subscribe(sse)).rejects.toThrow('has ended');
  });

  it('closes a connection that finishes opening after the run was stopped, and sends nothing', async () => {
    const { bridge } = fakeBridge();
    let connected: (() => void) | undefined;
    bridge.mqtt.connect.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          connected = () => resolve({ success: true });
        })
    );
    const transport = createArazzoDesktopTransport(
      bridge as unknown as ArazzoDesktopBridge,
      () => 'late'
    );
    const sending = transport.send(
      target({ protocol: 'mqtt', serverUrl: 'mqtt://localhost:1883' }),
      {
        headers: {},
        payload: 'x',
      }
    );
    await transport.dispose();
    connected?.();
    await expect(sending).rejects.toThrow('has ended');
    expect(bridge.mqtt.publish).not.toHaveBeenCalled();
    expect(bridge.mqtt.disconnect).toHaveBeenLastCalledWith({ connectionId: 'arazzo-late' });
  });

  it('logs in with a saved password copied to the handle bound to the run connection', async () => {
    const { bridge } = fakeBridge();
    const copies: [string, string][] = [];
    const removed: string[] = [];
    const document = {
      id: 'doc-1',
      brokerLogins: {
        'events.local': { username: 'svc', mechanism: 'SCRAM-SHA-256' as const, hasPassword: true },
        events: { username: 'device', hasPassword: true },
      },
    };
    const transport = createArazzoDesktopTransport(
      bridge as unknown as ArazzoDesktopBridge,
      () => 'run',
      {
        resolve: desktopLoginResolver(document),
        secrets: {
          copy: async (from, to) => {
            copies.push([from, to]);
            return true;
          },
          remove: async (key) => {
            removed.push(key);
          },
        },
      }
    );
    await transport.subscribe(target({}));
    expect(bridge.kafka.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: {
          securityProtocol: 'SASL_PLAINTEXT',
          sasl: {
            mechanism: 'SCRAM-SHA-256',
            username: 'svc',
            password: handleSecret(kafkaBoundSecretHandleId('arazzo-run', 'sasl-password')),
          },
        },
      })
    );
    await transport.send(
      target({ protocol: 'mqtt', serverName: 'other', serverUrl: 'mqtt://localhost:1883' }),
      { headers: {}, payload: 1 }
    );
    expect(bridge.mqtt.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        username: 'device',
        password: handleSecret(mqttBoundSecretHandleId('arazzo-run', 'password')),
      })
    );
    expect(copies).toEqual([
      ['arazzo:doc-1:events.local:password', 'kafka:arazzo-run:sasl-password'],
      ['arazzo:doc-1:events:password', 'mqtt:arazzo-run:password'],
    ]);
    // No plaintext anywhere in what crossed the bridge.
    expect(JSON.stringify(bridge.kafka.connect.mock.calls)).not.toContain('password":"');
    await transport.dispose();
    expect(removed.sort()).toEqual(['kafka:arazzo-run:sasl-password', 'mqtt:arazzo-run:password']);
  });

  it('fails a SASL login whose password was never saved, before connecting', async () => {
    const { bridge } = fakeBridge();
    const transport = createArazzoDesktopTransport(
      bridge as unknown as ArazzoDesktopBridge,
      () => 'x',
      {
        resolve: desktopLoginResolver({
          id: 'd',
          brokerLogins: { events: { username: 'svc', hasPassword: false } },
        }),
        secrets: { copy: async () => true, remove: async () => undefined },
      }
    );
    await expect(transport.subscribe(target({}))).rejects.toThrow(/no password/);
    expect(bridge.kafka.connect).not.toHaveBeenCalled();
  });
});
