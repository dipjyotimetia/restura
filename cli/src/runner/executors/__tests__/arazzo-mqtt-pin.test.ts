import { EventEmitter } from 'node:events';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { describe, expect, it, vi } from 'vitest';

/**
 * mqtt.js drops a custom `lookup` on plain `mqtt://` (its TCP builder calls
 * `net.createConnection({ port, host })`), so the CLI must dial the address
 * the broker guard vetted, as Electron's MQTT wire does, and keep the name
 * for the TLS check on `mqtts://`.
 */
const calls = vi.hoisted(() => ({ opts: [] as Array<Record<string, unknown>> }));
vi.mock('mqtt', () => ({
  connect: (_url: string, opts: Record<string, unknown>) => {
    calls.opts.push(opts);
    const client = Object.assign(new EventEmitter(), {
      publishAsync: async () => {},
      endAsync: async () => {},
      end: () => {},
    });
    setTimeout(() => client.emit('connect'), 0);
    return client;
  },
}));
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]),
}));

import { sendMqttMessage } from '../arazzo-mqtt';

const target = (serverUrl: string): ArazzoMessageTarget => ({
  kind: 'message',
  source: 'events',
  action: 'send',
  protocol: 'mqtt',
  serverUrl,
  address: 'orders',
  requiresAuth: false,
});

describe('Arazzo MQTT dial', () => {
  it('dials the vetted IP for a host name', async () => {
    calls.opts.length = 0;
    await sendMqttMessage(
      target('mqtt://broker.test:1883'),
      { headers: {}, payload: 'x' },
      {
        allowLocalhost: true,
      }
    );
    expect(calls.opts[0]).toMatchObject({ host: '127.0.0.1', hostname: '127.0.0.1' });
    expect(calls.opts[0]).not.toHaveProperty('lookup');
    expect(calls.opts[0]).not.toHaveProperty('servername');
  });

  it('keeps the name for the certificate check on mqtts', async () => {
    calls.opts.length = 0;
    await sendMqttMessage(
      target('mqtts://broker.test:8883'),
      { headers: {}, payload: 'x' },
      {
        allowLocalhost: true,
      }
    );
    expect(calls.opts[0]).toMatchObject({ host: '127.0.0.1', servername: 'broker.test' });
  });
});
