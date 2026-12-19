import { randomUUID } from 'node:crypto';
import { kafkaPasswordLogin } from '@shared/arazzo/broker-login';
import {
  type ArazzoMessage,
  type ArazzoSubscription,
  createBufferedSubscription,
  decodeMessagePayload,
  encodeMessagePayload,
} from '@shared/arazzo/messages';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import {
  assertBrokerUrlAllowed,
  type BrokerPolicy,
  brokerCredentials,
  guardedBrokerSocketFactory,
} from './broker-guard';

/**
 * Kafka transport for Arazzo message steps: a one-shot producer per send and a
 * fresh consumer group per receive subscription (`restura-arazzo-<uuid>`,
 * starting at the end offsets read when it is armed, autocommit off) so a run never moves another group's
 * offsets. Unauthenticated and TLS brokers only. `@platformatic/kafka` is
 * imported lazily so other CLI commands do not load it.
 */
const CONNECT_TIMEOUT_MS = 10_000;

async function clientOptions(target: ArazzoMessageTarget, policy: BrokerPolicy) {
  const url = await assertBrokerUrlAllowed(target.serverUrl, policy);
  const secure = url.protocol === 'kafkas:';
  const login = brokerCredentials(target, policy);
  const passwordLogin = login && kafkaPasswordLogin(login);
  if (login && !passwordLogin) {
    throw new Error(`The broker login for ${target.source} uses a mechanism this run cannot send.`);
  }
  return {
    ...(login && passwordLogin ? { sasl: { ...passwordLogin, password: login.password } } : {}),
    clientId: 'restura-arazzo',
    bootstrapBrokers: [url.host],
    connectTimeout: CONNECT_TIMEOUT_MS,
    // Advertised brokers from cluster metadata are dialled through the guard too.
    socketFactory: guardedBrokerSocketFactory(policy),
    ...(secure ? { tls: {} } : {}),
  };
}

function headerRecord(headers: Map<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of headers ?? []) out[key] = value;
  return out;
}

export async function sendKafkaMessage(
  target: ArazzoMessageTarget,
  message: ArazzoMessage,
  policy: BrokerPolicy
): Promise<void> {
  const kafka = await import('@platformatic/kafka');
  const producer = new kafka.Producer({
    ...(await clientOptions(target, policy)),
    serializers: kafka.stringSerializers,
  });
  try {
    await producer.send({
      messages: [
        {
          topic: target.address,
          value: encodeMessagePayload(message.payload),
          headers: message.headers,
        },
      ],
    });
  } finally {
    await producer.close().catch(() => {});
  }
}

export async function subscribeKafka(
  target: ArazzoMessageTarget,
  policy: BrokerPolicy
): Promise<ArazzoSubscription> {
  const kafka = await import('@platformatic/kafka');
  const consumer = new kafka.Consumer({
    ...(await clientOptions(target, policy)),
    groupId: `restura-arazzo-${randomUUID()}`,
    autocommit: false,
    deserializers: kafka.stringDeserializers,
  });
  let stream: Awaited<ReturnType<typeof consumer.consume>> | undefined;
  const buffered = createBufferedSubscription(async () => {
    await Promise.resolve(stream?.close()).catch(() => {});
    await consumer.close(true).catch(() => {});
  });
  try {
    // Pin the start to the end offsets read now (ListOffsets), not to LATEST,
    // which the stream resolves only after consume() returns: a message an
    // earlier step triggers in that gap would otherwise be skipped.
    const latest = await consumer.listOffsets({ topics: [target.address] });
    const offsets = (latest.get(target.address) ?? []).map((offset, partition) => ({
      topic: target.address,
      partition,
      offset,
    }));
    stream = await consumer.consume({
      topics: [target.address],
      mode: kafka.MessagesStreamModes.MANUAL,
      offsets,
    });
  } catch (error) {
    await consumer.close(true).catch(() => {});
    throw new Error(
      `Kafka consumer for ${target.address} failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  stream.on('data', (record: { value?: string; headers?: Map<string, string> }) => {
    buffered.push({
      headers: headerRecord(record.headers),
      payload: decodeMessagePayload(record.value),
    });
  });
  stream.on('error', (error: Error) => buffered.fail(error));
  return buffered.subscription;
}
