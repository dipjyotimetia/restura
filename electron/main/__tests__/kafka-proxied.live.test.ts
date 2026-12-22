// @vitest-environment node
//
// Kafka through the Settings proxy against a REAL broker: bootstrap, metadata,
// the advertised broker addresses, produce and consume all travel in tunnels.
// SKIPPED unless KAFKA_E2E=1 (see kafka-admin.live.test.ts for the broker).
import type * as KafkaLib from '@platformatic/kafka';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', on: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
}));

import { type MockProxyServerHandle, startMockProxyServer } from '../../../e2e/mocks/proxyServer';
import {
  type MockSocksProxyHandle,
  startMockSocksProxyServer,
} from '../../../e2e/mocks/socksProxyServer';
import { buildClientOptions } from '../handlers/kafka/client-options';
import { setExecutionPolicy } from '../security/execution-policy';

const d = process.env.KAFKA_E2E === '1' ? describe : describe.skip;
const sasl = { mechanism: 'SCRAM-SHA-256', username: 'restura', password: 'restura-secret' };
const auth = { username: 'corp', password: 's3cret' };

d('Kafka through the Settings proxy — live broker', () => {
  let kafka: typeof KafkaLib;
  let http: MockProxyServerHandle;
  let socks: MockSocksProxyHandle;

  beforeAll(async () => {
    kafka = await import('@platformatic/kafka');
    http = await startMockProxyServer();
    socks = await startMockSocksProxyServer({ auth });
  });
  afterAll(() => Promise.all([http?.close(), socks?.close()]));
  beforeEach(() => {
    http.reset();
    http.setBasicAuth(auth.username, auth.password);
    socks.reset();
  });

  const cases = (['http', 'socks5'] as const).flatMap((type) => [
    { type, port: 9092, auth: { securityProtocol: 'PLAINTEXT' } },
    { type, port: 9095, auth: { securityProtocol: 'SASL_SSL', sasl, tls: {} } },
  ]);
  it.each(cases)(
    'round-trips over $auth.securityProtocol through $type',
    async (c) => {
      setExecutionPolicy({
        security: { allowLocalhost: true, allowPrivateIPs: false },
        proxy: {
          enabled: true,
          type: c.type,
          host: '127.0.0.1',
          port: c.type === 'http' ? http.port : socks.port,
          bypassList: [],
          auth: { username: auth.username, password: { kind: 'inline', value: auth.password } },
        },
        timeout: 10_000,
        // The echo-local broker certificate is self-signed.
        tls: { verifySsl: false, serverCipherOrder: false, minTlsVersion: 'TLSv1.2' },
        certificates: { clientCertificates: [], caCertificates: [] },
      });
      const broker = `localhost:${c.port}`;
      const base = buildClientOptions({
        connectionId: 'proxied',
        clientId: 'restura-proxied',
        bootstrapBrokers: [broker],
        auth: c.auth,
      } as Parameters<typeof buildClientOptions>[0]) as KafkaLib.BaseOptions;
      const topic = `restura-proxied-${c.type}-${c.port}-${Date.now()}`;
      const admin = new kafka.Admin(base);
      await admin.createTopics({ topics: [topic], partitions: 1, replicas: 1 });
      await admin.close();

      const producer = new kafka.Producer({ ...base, serializers: kafka.stringSerializers });
      await producer.send({ messages: [{ topic, key: 'k', value: 'through the proxy' }] });
      await producer.close();

      const consumer = new kafka.Consumer({
        ...base,
        groupId: `${topic}-group`,
        deserializers: kafka.stringDeserializers,
      });
      const stream = await consumer.consume({
        topics: [topic],
        mode: kafka.MessagesStreamModes.EARLIEST,
      });
      for await (const message of stream) {
        expect(message.value).toBe('through the proxy');
        break;
      }
      await consumer.close(true);
      const hosts = c.type === 'http' ? http.connectHosts() : socks.connectHosts();
      expect(new Set(hosts)).toEqual(new Set([broker]));
      // More than the bootstrap: the advertised address was tunnelled as well.
      expect(hosts.length).toBeGreaterThan(1);
    },
    30_000
  );
});
