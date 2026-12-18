import {
  type ArazzoMessage,
  type ArazzoSubscription,
  createBufferedSubscription,
  decodeMessagePayload,
  encodeMessagePayload,
} from '@shared/arazzo/messages';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { guardedLookup } from '../undiciFetcher';
import { assertBrokerUrlAllowed, type BrokerPolicy } from './broker-guard';

/**
 * MQTT transport for Arazzo message steps (MQTT 5, so `in: header` parameters
 * travel as user properties). The broker URL passes the shared SSRF guard and
 * the socket dials through the CLI's guarded DNS lookup. Unauthenticated and
 * TLS brokers only; `mqtt` is imported lazily.
 */
const CONNECT_TIMEOUT_MS = 10_000;

type MqttClient = import('mqtt').MqttClient;

async function connect(target: ArazzoMessageTarget, policy: BrokerPolicy): Promise<MqttClient> {
  const url = await assertBrokerUrlAllowed(target.serverUrl, policy);
  const mqtt = await import('mqtt');
  const client = mqtt.connect(url.toString(), {
    protocolVersion: 5,
    connectTimeout: CONNECT_TIMEOUT_MS,
    reconnectPeriod: 0,
    clean: true,
    lookup: guardedLookup(policy.allowLocalhost, 'Broker', policy.allowPrivateIps === true),
  } as Parameters<typeof mqtt.connect>[1]);
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      client.end(true);
      reject(new Error(`MQTT broker ${url.host} refused the connection: ${error.message}`));
    };
    client.once('connect', () => {
      client.removeListener('error', onError);
      resolve();
    });
    client.once('error', onError);
  });
  return client;
}

function userProperties(headers: Record<string, string>): Record<string, string> | undefined {
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export async function sendMqttMessage(
  target: ArazzoMessageTarget,
  message: ArazzoMessage,
  policy: BrokerPolicy
): Promise<void> {
  const client = await connect(target, policy);
  try {
    const properties = userProperties(message.headers);
    await client.publishAsync(target.address, encodeMessagePayload(message.payload), {
      qos: 1,
      ...(properties ? { properties: { userProperties: properties } } : {}),
    });
  } finally {
    await client.endAsync().catch(() => {});
  }
}

export async function subscribeMqtt(
  target: ArazzoMessageTarget,
  policy: BrokerPolicy
): Promise<ArazzoSubscription> {
  const client = await connect(target, policy);
  const buffered = createBufferedSubscription(async () => {
    await client.endAsync().catch(() => {});
  });
  client.on('message', (topic, payload, packet) => {
    if (
      topic !== target.address &&
      !target.address.includes('+') &&
      !target.address.includes('#')
    ) {
      return;
    }
    const properties = packet.properties?.userProperties ?? {};
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(properties)) {
      headers[key] = Array.isArray(value) ? value.join(',') : String(value);
    }
    buffered.push({ headers, payload: decodeMessagePayload(payload) });
  });
  client.on('error', (error) => buffered.fail(error));
  try {
    await client.subscribeAsync(target.address, { qos: 1 });
  } catch (error) {
    await client.endAsync().catch(() => {});
    throw new Error(
      `MQTT subscribe to ${target.address} failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return buffered.subscription;
}
