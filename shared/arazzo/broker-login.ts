/**
 * Broker logins for Arazzo message steps. A login names the AsyncAPI server
 * it is for (`<source>.<server>`, or `<source>` for every server of a source)
 * and carries the user name and, for Kafka, the SASL mechanism. The password
 * never lives here: desktop sends a SecretRef handle resolved in Electron main
 * (ADR-0007), the CLI reads it from an environment variable at dial time.
 */
import type { ArazzoLoadedSource, ArazzoMessageProtocol, ArazzoMessageTarget } from './sources';

export const KAFKA_SASL_MECHANISMS = ['PLAIN', 'SCRAM-SHA-256', 'SCRAM-SHA-512'] as const;
export type ArazzoKafkaSaslMechanism = (typeof KAFKA_SASL_MECHANISMS)[number];

export interface ArazzoBrokerLogin {
  username: string;
  /** Kafka only; MQTT uses its CONNECT user name and password. */
  mechanism?: ArazzoKafkaSaslMechanism;
}

/** The keys a login for `target` may be stored under, most specific first. */
export function brokerLoginKeys(
  target: Pick<ArazzoMessageTarget, 'source' | 'serverName'>
): string[] {
  return target.serverName
    ? [`${target.source}.${target.serverName}`, target.source]
    : [target.source];
}

/** The login entry that applies to `target`, with the key it was found under. */
export function findBrokerLogin<T>(
  logins: Readonly<Record<string, T>> | undefined,
  target: Pick<ArazzoMessageTarget, 'source' | 'serverName'>
): { key: string; login: T } | undefined {
  if (!logins) return undefined;
  for (const key of brokerLoginKeys(target)) {
    if (Object.hasOwn(logins, key)) return { key, login: logins[key] as T };
  }
  return undefined;
}

export function isKafkaSaslMechanism(value: string): value is ArazzoKafkaSaslMechanism {
  return (KAFKA_SASL_MECHANISMS as readonly string[]).includes(value);
}

export interface ArazzoBrokerServer {
  /** `<source>.<server>`, the login key. */
  key: string;
  source: string;
  server: string;
  protocol: Exclude<ArazzoMessageProtocol, 'sse'>;
  host: string;
  /** The server declares a security requirement. */
  requiresAuth: boolean;
}

const BROKER_PROTOCOLS: Record<string, ArazzoBrokerServer['protocol']> = {
  kafka: 'kafka',
  'kafka-secure': 'kafka',
  mqtt: 'mqtt',
  'secure-mqtt': 'mqtt',
  mqtts: 'mqtt',
};

/** Every Kafka / MQTT server the AsyncAPI sources declare, for a login form. */
export function listBrokerServers(
  sources: Readonly<Record<string, ArazzoLoadedSource>>
): ArazzoBrokerServer[] {
  const out: ArazzoBrokerServer[] = [];
  for (const [source, loaded] of Object.entries(sources)) {
    if (loaded.type !== 'asyncapi') continue;
    const doc = loaded.document as { servers?: unknown } | null;
    const servers = doc && typeof doc.servers === 'object' && doc.servers ? doc.servers : {};
    for (const [server, value] of Object.entries(servers as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const entry = value as { protocol?: unknown; host?: unknown; security?: unknown };
      const protocol =
        typeof entry.protocol === 'string'
          ? BROKER_PROTOCOLS[entry.protocol.toLowerCase()]
          : undefined;
      if (!protocol) continue;
      out.push({
        key: `${source}.${server}`,
        source,
        server,
        protocol,
        host: typeof entry.host === 'string' ? entry.host : '',
        requiresAuth: Array.isArray(entry.security) && entry.security.length > 0,
      });
    }
  }
  return out;
}
