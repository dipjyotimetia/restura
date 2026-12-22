import { selectCertForUrl } from '@shared/protocol/cert-matcher';
import { assertExecutionPolicyReady, getExecutionPolicy } from './execution-policy';
import { type PolicyTransportProxy, settingsProxyForUrl } from './policy-transport';
import { tlsGroupOptions } from './tls-groups';
import { buildTlsClientMaterial } from './tls-material';

export interface BrokerTlsOptions {
  ca?: string;
  cert?: string;
  key?: string;
  passphrase?: string;
  pfx?: Buffer;
  rejectUnauthorized?: boolean;
  minVersion?: 'TLSv1' | 'TLSv1.1' | 'TLSv1.2' | 'TLSv1.3';
  ciphers?: string;
  ecdhCurve?: string;
  honorCipherOrder?: boolean;
}

interface MqttPolicyInput {
  brokerUrl: string;
  connectTimeout?: number;
  tls?: BrokerTlsOptions;
}

interface KafkaPolicyInput {
  bootstrapBrokers: readonly string[];
  usesTls: boolean;
  connectTimeout?: number;
  tls?: BrokerTlsOptions;
}

function selectedTls(url: URL, explicit?: BrokerTlsOptions): BrokerTlsOptions {
  const policy = getExecutionPolicy();
  const hostClientCert = selectCertForUrl(url, policy.certificates.clientCertificates);
  const hostCaCert = selectCertForUrl(url, policy.certificates.caCertificates);
  const material = buildTlsClientMaterial({
    clientCert: hostClientCert?.cert ?? policy.certificates.clientCert,
    caCert: hostCaCert ? { pem: hostCaCert.pem } : policy.certificates.caCert,
  }) as BrokerTlsOptions;

  const tls: BrokerTlsOptions = {
    ...material,
    rejectUnauthorized: policy.tls.verifySsl,
    ...tlsGroupOptions(),
    ...(policy.tls.serverCipherOrder ? { honorCipherOrder: true } : {}),
    ...(policy.tls.minTlsVersion ? { minVersion: policy.tls.minTlsVersion } : {}),
    ...(policy.tls.cipherSuites ? { ciphers: policy.tls.cipherSuites } : {}),
    ...explicit,
  };

  // A connection-specific PEM certificate replaces a global PFX. Passing both
  // leaves Node's selection ambiguous and violates field-level override semantics.
  if (explicit?.cert !== undefined || explicit?.key !== undefined) delete tls.pfx;
  return tls;
}

/**
 * Folds acknowledged global policy into a native MQTT connection. `proxy` is the
 * Settings proxy that applies to the broker, for raw and WebSocket transports
 * alike; the client dials through it (see handlers/mqtt/proxied-client.ts).
 */
export function resolveMqttExecutionPolicy<T extends MqttPolicyInput>(
  config: T
): T & { connectTimeout: number; tls?: BrokerTlsOptions; proxy?: PolicyTransportProxy } {
  assertExecutionPolicyReady();
  const url = new URL(config.brokerUrl);
  const proxy = settingsProxyForUrl(url);
  const usesTls = url.protocol === 'mqtts:' || url.protocol === 'wss:';
  return {
    ...config,
    connectTimeout: config.connectTimeout ?? getExecutionPolicy().timeout,
    ...(usesTls ? { tls: selectedTls(url, config.tls) } : {}),
    ...(proxy ? { proxy } : {}),
  };
}

/** Stable comparison key for resolved TLS material (Buffers compared by content). */
function tlsFingerprint(tls: BrokerTlsOptions): string {
  return JSON.stringify(
    Object.entries(tls)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, Buffer.isBuffer(v) ? v.toString('base64') : v])
  );
}

/**
 * Folds acknowledged global policy into a native Kafka connection. The proxy is
 * chosen per broker at dial time (kafka-socket-factory.ts), because a cluster
 * advertises brokers the bootstrap list does not name. The client takes a single TLS context for every broker, so bootstrap
 * brokers whose host-matched certificates differ are rejected rather than
 * silently dialled with the first broker's material.
 */
export function resolveKafkaExecutionPolicy<T extends KafkaPolicyInput>(
  config: T
): T & { connectTimeout: number; tls?: BrokerTlsOptions } {
  assertExecutionPolicyReady();
  if (config.bootstrapBrokers.length === 0) {
    throw new Error('Kafka connection requires at least one bootstrap broker');
  }
  let tls: BrokerTlsOptions | undefined;
  let tlsKey: string | undefined;
  for (const broker of config.bootstrapBrokers) {
    const url = new URL(`kafka://${broker}`);
    if (!config.usesTls) continue;
    const brokerTls = selectedTls(url, config.tls);
    const key = tlsFingerprint(brokerTls);
    if (tls === undefined) {
      tls = brokerTls;
      tlsKey = key;
    } else if (key !== tlsKey) {
      throw new Error(
        `Kafka bootstrap brokers resolve to different TLS certificates (${config.bootstrapBrokers[0]} vs ${broker}); the Kafka client uses one TLS context for every broker — split them into separate connections`
      );
    }
  }

  return {
    ...config,
    connectTimeout: config.connectTimeout ?? getExecutionPolicy().timeout,
    ...(tls ? { tls } : {}),
  };
}

/**
 * Folds acknowledged global policy into a Confluent Schema Registry HTTP(S)
 * client. HTTPS registries get the same host-selected TLS material as broker
 * connections (custom CA, mTLS client cert, verify toggle, cipher/min-version).
 * Like the Kafka brokers it serves, the registry is dialled through the Settings
 * proxy when one applies to its host.
 */
export function resolveSchemaRegistryExecutionPolicy(registryUrl: string): {
  timeout: number;
  tls?: BrokerTlsOptions;
  proxy?: PolicyTransportProxy;
} {
  assertExecutionPolicyReady();
  const url = new URL(registryUrl);
  const proxy = settingsProxyForUrl(url);
  return {
    timeout: getExecutionPolicy().timeout,
    ...(url.protocol === 'https:' ? { tls: selectedTls(url) } : {}),
    ...(proxy ? { proxy } : {}),
  };
}
