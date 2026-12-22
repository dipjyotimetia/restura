/**
 * Live broker logins for Arazzo message steps through the CLI's Kafka
 * transport, against the local Redpanda from echo-local/docker-compose.yml:
 * SASL_PLAINTEXT on :9094 and SASL_SSL on :9095, SCRAM-SHA-256 user
 * `restura` / `restura-secret`, broker certificate self-signed for localhost.
 *
 *   docker compose -f echo-local/docker-compose.yml up -d --wait kafka
 *   docker compose -f echo-local/docker-compose.yml up kafka-setup
 *   docker cp kafka:/etc/redpanda/certs/broker.crt /tmp/redpanda-broker.crt
 *   ARAZZO_BROKERS_E2E=1 ARAZZO_KAFKA_CA=/tmp/redpanda-broker.crt \
 *     npx vitest run --root cli src/runner/__tests__/arazzo-broker-auth.live.test.ts
 *
 * Without ARAZZO_KAFKA_CA the test copies the certificate out of the `kafka`
 * container with `docker cp`. OAUTHBEARER and AWS MSK IAM need a real IdP /
 * MSK cluster and are covered by unit tests only.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { beforeAll, describe, expect, it } from 'vitest';
import { startMockProxyServer } from '../../../../e2e/mocks/proxyServer';
import {
  parseBrokerLogins,
  parseBrokerProxy,
  parseBrokerTls,
} from '../../commands/brokerAuthFlags';
import { sendKafkaMessage, subscribeKafka } from '../executors/arazzo-kafka';
import type { BrokerPolicy } from '../executors/broker-guard';

const LIVE = process.env.ARAZZO_BROKERS_E2E === '1';
const SASL = process.env.ARAZZO_KAFKA_SASL_BROKER ?? 'localhost:9094';
const SASL_SSL = process.env.ARAZZO_KAFKA_SASL_SSL_BROKER ?? 'localhost:9095';
const PASSWORD_ENV = 'ARAZZO_LIVE_KAFKA_PASS';
const WRONG_ENV = 'ARAZZO_LIVE_KAFKA_WRONG_PASS';
const TOPIC = `restura.arazzo.auth.${randomUUID().slice(0, 8)}`;

function brokerCa(): string {
  if (process.env.ARAZZO_KAFKA_CA) return process.env.ARAZZO_KAFKA_CA;
  const path = join(mkdtempSync(join(tmpdir(), 'restura-redpanda-ca-')), 'broker.crt');
  execFileSync('docker', ['cp', 'kafka:/etc/redpanda/certs/broker.crt', path], {
    stdio: 'ignore',
  });
  return path;
}

const target = (serverUrl: string): ArazzoMessageTarget => ({
  kind: 'message',
  source: 'shopEvents',
  serverName: 'kafka',
  action: 'receive',
  protocol: 'kafka',
  serverUrl,
  address: TOPIC,
  requiresAuth: true,
});

const policy = (auth: string[], tls: string[] = []): BrokerPolicy => ({
  allowLocalhost: true,
  logins: parseBrokerLogins(auth),
  tls: parseBrokerTls(tls),
});

/** Every message and code in an error, its causes and aggregated errors. */
function errorText(error: unknown, seen = new Set<unknown>()): string {
  if (!(error instanceof Error) || seen.has(error)) return '';
  seen.add(error);
  const inner = [error.cause, ...(((error as { errors?: unknown[] }).errors ?? []) as unknown[])];
  const code = String((error as { code?: unknown }).code ?? '');
  return [error.message, code, ...inner.map((e) => errorText(e, seen))].join(' ');
}

async function roundTrip(serverUrl: string, p: BrokerPolicy): Promise<unknown> {
  const subscription = await subscribeKafka(target(serverUrl), p);
  try {
    const orderId = `ord-${randomUUID()}`;
    await sendKafkaMessage(target(serverUrl), { headers: {}, payload: { orderId } }, p);
    const message = await subscription.next(
      (candidate) => (candidate.payload as { orderId?: string } | undefined)?.orderId === orderId,
      20_000,
      new AbortController().signal
    );
    return message.payload;
  } finally {
    await subscription.close();
  }
}

describe.skipIf(!LIVE)('Arazzo broker logins on live Redpanda', () => {
  let ca = '';
  const scram = [`shopEvents.kafka=scram-sha-256:restura:${PASSWORD_ENV}`];

  beforeAll(async () => {
    process.env[PASSWORD_ENV] = 'restura-secret';
    process.env[WRONG_ENV] = 'not-the-password';
    ca = brokerCa();
    const kafka = await import('@platformatic/kafka');
    const admin = new kafka.Admin({
      clientId: 'restura-arazzo-live',
      bootstrapBrokers: [SASL],
      sasl: { mechanism: 'SCRAM-SHA-256', username: 'restura', password: 'restura-secret' },
    });
    try {
      await admin.createTopics({ topics: [TOPIC], partitions: 1, replicas: 1 });
    } finally {
      await admin.close();
    }
  }, 60_000);

  it('sends and receives with SCRAM-SHA-256 over SASL_PLAINTEXT', async () => {
    const payload = await roundTrip(`kafka://${SASL}`, policy(scram));
    expect(payload).toMatchObject({ orderId: expect.stringMatching(/^ord-/) });
  }, 60_000);

  it('fails with a wrong password and never prints it', async () => {
    const error = await sendKafkaMessage(
      target(`kafka://${SASL}`),
      { headers: {}, payload: { orderId: 'x' } },
      policy([`shopEvents.kafka=scram-sha-256:restura:${WRONG_ENV}`])
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const text = errorText(error);
    expect(text).toMatch(/SASL authentication failed|SASL_AUTHENTICATION_FAILED/i);
    expect(text).not.toContain('not-the-password');
    expect(text).not.toContain('restura-secret');
  }, 60_000);

  it('sends and receives over SASL_SSL with --broker-tls ca=', async () => {
    const payload = await roundTrip(`kafkas://${SASL_SSL}`, policy(scram, [`shopEvents=ca=${ca}`]));
    expect(payload).toMatchObject({ orderId: expect.stringMatching(/^ord-/) });
  }, 60_000);

  it('sends and receives through --broker-proxy, by a name only the proxy resolves', async () => {
    const [, port] = SASL.split(':');
    const proxy = await startMockProxyServer();
    proxy.setBasicAuth('corp', 'pw');
    const brokerProxy = parseBrokerProxy(`http://corp:pw@127.0.0.1:${proxy.port}`);
    try {
      // The broker then advertises localhost, which is always dialled directly.
      const payload = await roundTrip(`kafka://kafka.corp.test:${port}`, {
        ...policy(scram),
        ...(brokerProxy ? { proxy: brokerProxy } : {}),
      });
      expect(payload).toMatchObject({ orderId: expect.stringMatching(/^ord-/) });
      expect(new Set(proxy.connectHosts())).toEqual(new Set([`kafka.corp.test:${port}`]));
    } finally {
      await proxy.close();
    }
  }, 60_000);

  it('refuses the self-signed broker certificate without ca=', async () => {
    const error = await sendKafkaMessage(
      target(`kafkas://${SASL_SSL}`),
      { headers: {}, payload: { orderId: 'x' } },
      policy(scram)
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const text = errorText(error);
    expect(text).toMatch(/self[- ]signed|SELF_SIGNED/i);
  }, 60_000);
});
