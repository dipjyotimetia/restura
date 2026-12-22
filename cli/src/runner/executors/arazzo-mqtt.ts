import { isIP } from 'node:net';
import { type ConnectionOptions, connect as connectTls } from 'node:tls';
import {
  type ArazzoMessage,
  type ArazzoSubscription,
  createBufferedSubscription,
  decodeMessagePayload,
  encodeMessagePayload,
} from '@shared/arazzo/messages';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { openProxyTunnel } from '../envProxy';
import { mqttAuthOptions } from './broker-auth';
import { type BrokerPolicy, resolveBrokerUrl } from './broker-guard';

/**
 * MQTT transport for Arazzo message steps (MQTT 5, so `in: header` parameters
 * travel as user properties). The broker URL passes the shared SSRF guard and
 * the socket dials the address that guard vetted, or the `--broker-proxy`. Logins (user name
 * and password, client certificate, custom CA) come from `broker-auth.ts`;
 * `mqtt` is imported lazily.
 */
const CONNECT_TIMEOUT_MS = 10_000;

type MqttClient = import('mqtt').MqttClient;

async function connect(
  target: ArazzoMessageTarget,
  policy: BrokerPolicy,
  signal?: AbortSignal
): Promise<MqttClient> {
  const { url, hostname, ip, proxy } = await resolveBrokerUrl(target.serverUrl, policy);
  const auth = await mqttAuthOptions(target, url, policy);
  const mqtt = await import('mqtt');
  // mqtt.js forwards `lookup` only on `mqtts://` (tls.connect); its plain TCP
  // builder drops it and would resolve the name again, unguarded. So, like
  // Electron's MQTT wire, dial the IP the guard just vetted and keep the
  // name for the TLS certificate check (SNI + identity).
  const secure = url.protocol === 'mqtts:';
  const options = {
    ...auth,
    protocolVersion: 5,
    connectTimeout: CONNECT_TIMEOUT_MS,
    reconnectPeriod: 0,
    clean: true,
    ...(secure && isIP(hostname) === 0 ? { servername: hostname } : {}),
  } as import('mqtt').IClientOptions;
  let client: MqttClient;
  if (proxy) {
    // mqtt.js cannot tunnel, so it gets the open stream. One dial only: there is
    // no reconnect.
    const port = Number(url.port) || (secure ? 8883 : 1883);
    const tunnel = await openProxyTunnel(
      proxy,
      { hostname, port },
      { timeoutMs: CONNECT_TIMEOUT_MS, signal }
    );
    const stream = secure
      ? connectTls({ ...(options as ConnectionOptions), socket: tunnel, host: hostname })
      : tunnel;
    client = new mqtt.MqttClient(() => stream, { ...options, protocol: secure ? 'mqtts' : 'mqtt' });
  } else {
    client = mqtt.connect(url.toString(), { ...options, host: ip, hostname: ip } as typeof options);
  }
  // Settles on CONNACK, an error, the socket closing (mqtt.js emits nothing
  // more after `close` with reconnectPeriod 0) or abort, so it can never hang.
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      client.removeListener('connect', onConnect);
      client.removeListener('error', onError);
      client.removeListener('close', onClose);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (message: string) => {
      cleanup();
      client.end(true);
      reject(new Error(message));
    };
    const onConnect = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) =>
      fail(`MQTT broker ${url.host} refused the connection: ${error.message}`);
    const onClose = () => fail(`MQTT broker ${url.host} closed the connection before CONNACK.`);
    const onAbort = () => fail('Stopped.');
    if (signal?.aborted) return onAbort();
    client.once('connect', onConnect);
    client.once('error', onError);
    client.once('close', onClose);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  return client;
}

function userProperties(headers: Record<string, string>): Record<string, string> | undefined {
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export async function sendMqttMessage(
  target: ArazzoMessageTarget,
  message: ArazzoMessage,
  policy: BrokerPolicy,
  signal?: AbortSignal
): Promise<void> {
  const client = await connect(target, policy, signal);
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
  policy: BrokerPolicy,
  signal?: AbortSignal
): Promise<ArazzoSubscription> {
  const client = await connect(target, policy, signal);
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
  client.on('close', () =>
    buffered.fail(new Error(`MQTT connection for ${target.address} closed.`))
  );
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
