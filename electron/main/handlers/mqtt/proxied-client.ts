/**
 * MQTT over the Settings proxy. mqtt.js has no HTTP CONNECT support, so a raw
 * `mqtt:` / `mqtts:` client gets its byte stream from the shared proxy tunnel
 * (HTTP, HTTPS and SOCKS proxies alike). `ws:` / `wss:` brokers keep mqtt.js'
 * own WebSocket stream, whose socket comes from `wsOptions.createConnection`.
 */
import type * as MqttLib from 'mqtt';
import type { MqttClient } from 'mqtt';
import type { BrokerTlsOptions } from '../../security/broker-execution-policy';
import type { PolicyTransportProxy } from '../../security/policy-transport';
import { lazyProxyStream } from '../../security/proxy-tunnel';
import { isWebSocketBroker, type MqttClientOptions } from './wire';

/** The broker's userinfo, which `mqtt.connect` would read from the URL. */
function urlCredentials(url: URL): Pick<MqttClientOptions, 'username' | 'password'> {
  return {
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
  };
}

export function createMqttClient(
  mqtt: typeof MqttLib,
  brokerUrl: string,
  options: MqttClientOptions,
  { proxy, tls }: { proxy?: PolicyTransportProxy; tls?: BrokerTlsOptions }
): MqttClient {
  if (!proxy || isWebSocketBroker(brokerUrl)) return mqtt.connect(brokerUrl, options);

  const url = new URL(brokerUrl);
  const secure = url.protocol === 'mqtts:';
  const target = {
    host: url.hostname,
    port: url.port ? Number(url.port) : secure ? 8883 : 1883,
    secure,
  };
  // Called again on every reconnect: each attempt opens its own tunnel.
  const client = new mqtt.MqttClient(() => lazyProxyStream(proxy, target, tls), {
    ...urlCredentials(url),
    ...options,
    protocol: secure ? 'mqtts' : 'mqtt',
  });
  // As `mqtt.connect` does: an error before the caller subscribes is not fatal.
  client.on('error', () => {});
  return client;
}
