/**
 * Live cross-protocol Arazzo run (issue #1512): HTTP → wait for a Kafka event
 * → publish MQTT, through the real CLI transports, against the local Redpanda
 * (kafka:9092) and EMQX (mqtt:1883) brokers from echo-local/docker-compose.yml.
 *
 *   docker compose -f echo-local/docker-compose.yml up -d --wait kafka emqx
 *   ARAZZO_BROKERS_E2E=1 npx vitest run --root cli src/runner/__tests__/arazzo-cross-protocol.live.test.ts
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { FIXTURES } from '@shared/arazzo/__tests__/helpers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runArazzoWorkflow } from '../arazzoRunner';

const LIVE = process.env.ARAZZO_BROKERS_E2E === '1';
const KAFKA = process.env.ARAZZO_KAFKA_BROKER ?? 'localhost:9092';
const MQTT = process.env.ARAZZO_MQTT_BROKER ?? 'mqtt://localhost:1883';
const TOPIC = 'shop.orders.created';

describe.skipIf(!LIVE)('Arazzo cross-protocol workflow on live brokers', () => {
  let server: Server;
  let base = '';
  let kafka: typeof import('@platformatic/kafka');

  beforeAll(async () => {
    kafka = await import('@platformatic/kafka');
    const admin = new kafka.Admin({ clientId: 'restura-arazzo-live', bootstrapBrokers: [KAFKA] });
    try {
      await admin.createTopics({ topics: [TOPIC], partitions: 1, replicas: 1 });
    } catch {
      /* the topic already exists */
    } finally {
      await admin.close();
    }
    // The shop: answers POST /orders, then emits the order event on Kafka.
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', async () => {
        const order = JSON.parse(body) as { sku: string; quantity: number };
        const orderId = `ord-${randomUUID()}`;
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ orderId }));
        const producer = new kafka.Producer({
          clientId: 'restura-arazzo-shop',
          bootstrapBrokers: [KAFKA],
          serializers: kafka.stringSerializers,
        });
        // An unrelated order first: correlation must skip it.
        await producer.send({
          messages: [
            {
              topic: TOPIC,
              value: JSON.stringify({ orderId: 'someone-else', status: 'CREATED', total: 1 }),
            },
            {
              topic: TOPIC,
              value: JSON.stringify({ orderId, status: 'CREATED', total: order.quantity * 5 }),
            },
          ],
        });
        await producer.close();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(
    () => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  );

  it('creates an order over HTTP, waits for its Kafka event, then publishes the shipment over MQTT', async () => {
    const mqtt = await import('mqtt');
    const observer = await mqtt.connectAsync(MQTT, { protocolVersion: 5 });
    const received = new Promise<{ payload: unknown; headers: Record<string, unknown> }>(
      (resolve) => {
        observer.on('message', (_topic, payload, packet) =>
          resolve({
            payload: JSON.parse(payload.toString()),
            headers: packet.properties?.userProperties ?? {},
          })
        );
      }
    );
    await observer.subscribeAsync('shop/shipments/requested', { qos: 1 });
    try {
      process.env.ARAZZO_LIVE_MQTT_PASS ??= 'live-only';
      const outcome = await runArazzoWorkflow(join(FIXTURES, 'cross-protocol.arazzo.yaml'), {
        inputs: { sku: 'SKU-LIVE', quantity: 3 },
        serverOverrides: {
          shopApi: base,
          'shopEvents.kafka': `kafka://${KAFKA}`,
          'shopEvents.mqtt': MQTT,
        },
        // The local EMQX accepts any login: this proves the MQTT login reaches CONNECT.
        brokerLogins: {
          'shopEvents.mqtt': { username: 'arazzo-live', passwordEnv: 'ARAZZO_LIVE_MQTT_PASS' },
        },
        timeoutMs: 30_000,
        allowLocalhost: true,
      });
      expect(outcome.execution?.error).toBeUndefined();
      expect(outcome.execution?.status).toBe('success');
      const orderId = outcome.execution?.outputs.orderId as string;
      expect(orderId).toMatch(/^ord-/);
      expect(outcome.execution?.outputs.total).toBe(15);
      const shipment = await received;
      expect(shipment.payload).toEqual({ orderId, sku: 'SKU-LIVE', total: 15 });
      expect(shipment.headers['x-order-id']).toBe(orderId);
    } finally {
      await observer.endAsync();
    }
  }, 60_000);
});
