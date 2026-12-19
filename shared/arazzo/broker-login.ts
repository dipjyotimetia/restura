/**
 * Broker logins for Arazzo message steps. A login names the AsyncAPI server
 * it is for (`<source>.<server>`, or `<source>` for every server of a source)
 * and carries what is not secret: the user name, the Kafka SASL mechanism,
 * the AWS region and named profile for MSK IAM, and the paths of TLS files.
 * The password, OAuth token and key passphrase never live here: desktop sends
 * a SecretRef handle resolved in Electron main (ADR-0007), the CLI reads them
 * from environment variables at dial time.
 */
import { findNonMskBrokers } from '../protocol/kafka-sasl-policy';
import type { ArazzoLoadedSource, ArazzoMessageProtocol, ArazzoMessageTarget } from './sources';

/** SASL mechanisms that log in with a user name and password. */
export const KAFKA_SASL_MECHANISMS = ['PLAIN', 'SCRAM-SHA-256', 'SCRAM-SHA-512'] as const;
export type ArazzoKafkaSaslMechanism = (typeof KAFKA_SASL_MECHANISMS)[number];

/** Every Kafka mechanism an Arazzo login may use. */
export const KAFKA_LOGIN_MECHANISMS = [
  ...KAFKA_SASL_MECHANISMS,
  'OAUTHBEARER',
  'AWS_MSK_IAM',
] as const;
export type ArazzoKafkaLoginMechanism = (typeof KAFKA_LOGIN_MECHANISMS)[number];

/** TLS files read where the broker is dialled (Electron main, the CLI). Paths only. */
export interface ArazzoBrokerTls {
  /** PEM CA bundle that replaces the system trust store. */
  caPath?: string;
  /** PEM client certificate; needs `keyPath`. */
  certPath?: string;
  /** PEM private key of the client certificate; needs `certPath`. */
  keyPath?: string;
}

export interface ArazzoBrokerLogin {
  /** PLAIN / SCRAM and MQTT user name. Absent for OAUTHBEARER, AWS MSK IAM and certificate-only logins. */
  username?: string;
  /** Kafka only; MQTT uses its CONNECT user name and password. PLAIN when a user name is set without one. */
  mechanism?: ArazzoKafkaLoginMechanism;
  /** AWS MSK IAM: the cluster's region, such as `eu-west-1`. */
  region?: string;
  /** AWS MSK IAM: the named AWS profile whose credentials sign the token. */
  profile?: string;
  /** Client certificate and custom CA, for `kafkas:` and `mqtts:` servers only. */
  tls?: ArazzoBrokerTls;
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

export function isKafkaLoginMechanism(value: string): value is ArazzoKafkaLoginMechanism {
  return (KAFKA_LOGIN_MECHANISMS as readonly string[]).includes(value);
}

const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d+$/;
const AWS_PROFILE = /^[A-Za-z0-9._+=,@-]+$/;

function present(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

function hasTlsFiles(tls: ArazzoBrokerTls | undefined): boolean {
  return present(tls?.caPath) || present(tls?.certPath) || present(tls?.keyPath);
}

/** The Kafka mechanism a login uses: PLAIN when only a user name is set. */
function kafkaMechanism(login: ArazzoBrokerLogin): string | undefined {
  return login.mechanism ?? (present(login.username) ? 'PLAIN' : undefined);
}

/**
 * The PLAIN / SCRAM user name and mechanism of a Kafka login, or undefined
 * when it uses another mechanism (OAUTHBEARER, AWS MSK IAM) or none.
 */
export function kafkaPasswordLogin(
  login: ArazzoBrokerLogin
): { mechanism: ArazzoKafkaSaslMechanism; username: string } | undefined {
  const mechanism = kafkaMechanism(login);
  if (mechanism === undefined || !isKafkaSaslMechanism(mechanism) || !present(login.username)) {
    return undefined;
  }
  return { mechanism, username: login.username };
}

/**
 * True when the login takes a secret typed by the user: the password of a
 * PLAIN / SCRAM or MQTT login, or the OAUTHBEARER token. AWS MSK IAM signs
 * with the AWS profile and certificate-only logins have none (a key
 * passphrase is separate and always optional).
 */
export function brokerLoginNeedsSecret(
  protocol: ArazzoBrokerServer['protocol'],
  login: ArazzoBrokerLogin
): boolean {
  if (protocol === 'mqtt') return present(login.username);
  const mechanism = kafkaMechanism(login);
  return mechanism !== undefined && mechanism !== 'AWS_MSK_IAM';
}

function kafkaProblem(login: ArazzoBrokerLogin): string | undefined {
  const mechanism = kafkaMechanism(login);
  if (mechanism === undefined) return undefined;
  if (!isKafkaLoginMechanism(mechanism)) return `Unknown Kafka SASL mechanism ${mechanism}.`;
  if (mechanism === 'OAUTHBEARER' || mechanism === 'AWS_MSK_IAM') {
    if (present(login.username)) return `${mechanism} logins take no user name.`;
  } else if (!present(login.username)) {
    return 'Enter a user name.';
  }
  if (mechanism !== 'AWS_MSK_IAM') return undefined;
  if (!present(login.region)) return 'Enter the AWS region of the MSK cluster.';
  if (!AWS_REGION.test(login.region)) return `${login.region} is not an AWS region name.`;
  if (present(login.profile) && !AWS_PROFILE.test(login.profile)) {
    return 'The AWS profile name may use letters, digits and . _ + = , @ - only.';
  }
  return undefined;
}

/**
 * Why `login` cannot be saved for a `protocol` server, or undefined when it is
 * complete. Checks the login alone; {@link brokerLoginServerProblem} checks it
 * against the server URL.
 */
export function brokerLoginProblem(
  protocol: ArazzoBrokerServer['protocol'],
  login: ArazzoBrokerLogin
): string | undefined {
  if (protocol === 'mqtt' && login.mechanism !== undefined) {
    return 'MQTT logins take a user name and password, not a SASL mechanism.';
  }
  const problem = protocol === 'kafka' ? kafkaProblem(login) : undefined;
  if (problem) return problem;
  if (present(login.tls?.certPath) !== present(login.tls?.keyPath)) {
    return 'A client certificate needs both the certificate and the key file.';
  }
  const authenticates =
    protocol === 'kafka' ? kafkaMechanism(login) !== undefined : present(login.username);
  if (!authenticates && !hasTlsFiles(login.tls)) {
    return protocol === 'kafka'
      ? 'Choose a mechanism or add a client certificate.'
      : 'Enter a user name or add a client certificate.';
  }
  return undefined;
}

/**
 * Why `login` does not fit the server it is used for, or undefined when it
 * does. `host` is the server's `host[:port]`; `secure` is true for `kafkas:`
 * and `mqtts:`. TLS files need a TLS server, and an AWS MSK IAM token is only
 * presented over TLS to an MSK endpoint in the login's region, because the
 * token is not bound to a cluster.
 */
export function brokerLoginServerProblem(
  login: ArazzoBrokerLogin,
  server: { protocol: ArazzoBrokerServer['protocol']; secure: boolean; host: string }
): string | undefined {
  const scheme = server.protocol === 'kafka' ? 'kafkas:' : 'mqtts:';
  if (!server.secure && hasTlsFiles(login.tls)) {
    return `TLS files need a ${scheme} server URL; ${server.host} does not use TLS.`;
  }
  if (login.mechanism !== 'AWS_MSK_IAM') return undefined;
  if (!server.secure)
    return `AWS MSK IAM needs a kafkas: (TLS) server URL; ${server.host} does not use TLS.`;
  const region = login.region ?? '';
  if (findNonMskBrokers([server.host], region).length > 0) {
    return `AWS MSK IAM tokens are only sent to MSK endpoints in ${region} (*.kafka.${region}.amazonaws.com); ${server.host} is not one.`;
  }
  return undefined;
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
  /** The server's protocol uses TLS (`kafka-secure`, `mqtts`, `secure-mqtt`). */
  secure: boolean;
}

const BROKER_PROTOCOLS: Record<string, readonly [ArazzoBrokerServer['protocol'], boolean]> = {
  kafka: ['kafka', false],
  'kafka-secure': ['kafka', true],
  mqtt: ['mqtt', false],
  'secure-mqtt': ['mqtt', true],
  mqtts: ['mqtt', true],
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
      const known =
        typeof entry.protocol === 'string'
          ? BROKER_PROTOCOLS[entry.protocol.toLowerCase()]
          : undefined;
      if (!known) continue;
      const [protocol, secure] = known;
      out.push({
        key: `${source}.${server}`,
        source,
        server,
        protocol,
        host: typeof entry.host === 'string' ? entry.host : '',
        requiresAuth: Array.isArray(entry.security) && entry.security.length > 0,
        secure,
      });
    }
  }
  return out;
}
