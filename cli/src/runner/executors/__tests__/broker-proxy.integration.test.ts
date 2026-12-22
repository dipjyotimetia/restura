/**
 * `--broker-proxy` on the wire: MQTT and MQTTS to a broker whose name only the
 * proxy can resolve, and the socket the Kafka client is given.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import * as mqttPacket from 'mqtt-packet';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type MockProxyServerHandle,
  startMockProxyServer,
} from '../../../../../e2e/mocks/proxyServer';
import { startTlsFront, type TlsFrontHandle } from '../../../../../e2e/mocks/tlsFront';
import { bindLocalhost, closeServer } from '../../../../../e2e/utils/serverHelpers';
import { ensureCerts } from '../../../../../echo-local/certs';
import { parseBrokerProxy } from '../../../commands/brokerAuthFlags';
import { sendMqttMessage, subscribeMqtt } from '../arazzo-mqtt';
import { type BrokerPolicy, guardedBrokerSocketFactory } from '../broker-guard';

const HOST = 'broker.corp.test';
const live = new Set<Socket>();
let dir: string;
let caPath: string;
let broker: Server;
let plainPort: number;
let secure: TlsFrontHandle;
let proxy: MockProxyServerHandle;

/** A broker that sends every published message back to its publisher and subscribers. */
function serveMqtt(socket: Socket): void {
  const parser = mqttPacket.parser({ protocolVersion: 5 });
  const reply = (packet: mqttPacket.Packet) =>
    socket.write(mqttPacket.generate(packet, { protocolVersion: 5 }));
  parser.on('packet', (packet) => {
    if (packet.cmd === 'connect') reply({ cmd: 'connack', reasonCode: 0, sessionPresent: false });
    if (packet.cmd === 'subscribe') {
      reply({ cmd: 'suback', messageId: packet.messageId!, granted: [0] } as mqttPacket.Packet);
      reply({
        cmd: 'publish',
        topic: 'orders',
        payload: '{"id":1}',
        qos: 0,
        dup: false,
        retain: false,
      });
    }
    if (packet.cmd === 'publish' && packet.qos === 1)
      reply({ cmd: 'puback', messageId: packet.messageId!, reasonCode: 0 } as mqttPacket.Packet);
  });
  socket.on('data', (chunk) => parser.parse(chunk));
  socket.on('error', () => {});
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'restura-broker-proxy-'));
  const certs = ensureCerts({ dir, domain: HOST });
  caPath = certs.caCertPath;
  broker = createServer((socket) => {
    live.add(socket);
    serveMqtt(socket);
  });
  plainPort = await bindLocalhost(broker);
  secure = await startTlsFront(plainPort, { key: certs.serverKey, cert: certs.serverCert });
  proxy = await startMockProxyServer();
}, 30_000);

afterAll(async () => {
  for (const socket of live) socket.destroy();
  await Promise.all([proxy.close(), secure.close(), closeServer(broker)]);
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  proxy.reset();
  proxy.setBasicAuth('corp', 'pw');
  vi.stubEnv('NO_PROXY', '');
  vi.stubEnv('no_proxy', '');
});
afterEach(() => vi.unstubAllEnvs());

const policy = (login = 'corp:pw', tls = false): BrokerPolicy => {
  const via = parseBrokerProxy(`http://${login}@127.0.0.1:${proxy.port}`);
  return {
    allowLocalhost: false,
    ...(tls ? { tls: { shop: { caPath } } } : {}),
    ...(via ? { proxy: via } : {}),
  };
};
const target = (scheme: 'mqtt' | 'mqtts', host = HOST): ArazzoMessageTarget => ({
  kind: 'message',
  source: 'shop',
  serverName: 'broker',
  action: 'receive',
  protocol: 'mqtt',
  serverUrl: `${scheme}://${host}:${scheme === 'mqtt' ? plainPort : secure.port}`,
  address: 'orders',
  requiresAuth: false,
});

describe.each(['mqtt', 'mqtts'] as const)('%s through --broker-proxy', (scheme) => {
  const tls = scheme === 'mqtts';

  it('sends and receives', async () => {
    await sendMqttMessage(
      target(scheme),
      { headers: {}, payload: { id: 1 } },
      policy('corp:pw', tls)
    );
    const subscription = await subscribeMqtt(target(scheme), policy('corp:pw', tls));
    const message = await subscription.next(() => true, 5_000, new AbortController().signal);
    expect(message.payload).toEqual({ id: 1 });
    await subscription.close();
    const { host } = new URL(target(scheme).serverUrl);
    expect(proxy.connectHosts()).toEqual([host, host]);
  });

  it('says the proxy refused the sign-in', async () => {
    await expect(
      sendMqttMessage(target(scheme), { headers: {}, payload: 1 }, policy('corp:no', tls))
    ).rejects.toThrow(/Proxy authentication required \(407\)/);
  });
});

describe('the Kafka socket', () => {
  const dial = (host: string, p = policy()) =>
    guardedBrokerSocketFactory(p)({ host, port: plainPort, signal: AbortSignal.timeout(5_000) });

  it('is a tunnel to the broker', async () => {
    const socket = await dial(HOST);
    expect(proxy.connectHosts()).toEqual([`${HOST}:${plainPort}`]);
    socket.destroy();
  });

  it('is not opened for a private address, and skips the proxy for NO_PROXY hosts', async () => {
    expect(() => dial('10.0.0.1')).toThrow(/private/i);
    vi.stubEnv('NO_PROXY', '.corp.test');
    const socket = await dial(HOST);
    await expect(
      new Promise((_, reject) => (socket as Socket).once('error', reject))
    ).rejects.toThrow(/ENOTFOUND|EAI_AGAIN/);
    expect(proxy.connectCount()).toBe(0);
  });
});

describe('--broker-proxy', () => {
  it('takes only an http:// proxy URL', () => {
    expect(parseBrokerProxy(undefined)).toBeUndefined();
    expect(() => parseBrokerProxy('https://p:1')).toThrow(/must be an http:\/\/ proxy URL/);
    expect(() => parseBrokerProxy('socks5://p:1')).toThrow(/--broker-proxy/);
  });
});
