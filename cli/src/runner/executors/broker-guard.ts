import { lookup } from 'node:dns/promises';
import { connect, isIP, type Socket, type TcpNetConnectOpts } from 'node:net';
import { type ArazzoBrokerLogin, findBrokerLogin } from '@shared/arazzo/broker-login';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { assertResolvedAddressAllowed, validateURL } from '@shared/protocol/url-validation';
import { guardedLookup } from '../undiciFetcher';

/**
 * SSRF guard for the brokers Arazzo message steps reach (Kafka, MQTT), with
 * the same policy as the CLI's HTTP path: cloud metadata always refused,
 * loopback only with `--allow-localhost`, private ranges only with
 * `--allow-private-ips`. The string check runs first, then every A/AAAA
 * record of a host name is checked (the CLI side of Electron's
 * `broker-dns-guard.ts`). MQTT dials through the guarded lookup, and Kafka
 * dials every connection, including the advertised brokers it learns from
 * cluster metadata, through {@link guardedBrokerSocketFactory}, so a
 * bootstrap broker cannot redirect the client to an internal address.
 */
export interface BrokerPolicy {
  allowLocalhost: boolean;
  allowPrivateIps?: boolean;
  /** `--broker-auth` logins keyed by `<source>.<server>` or `<source>`. */
  logins?: Readonly<Record<string, CliBrokerLogin>>;
}

/** A `--broker-auth` login: the password is read from `passwordEnv` when the broker is dialled. */
export interface CliBrokerLogin extends ArazzoBrokerLogin {
  passwordEnv: string;
}

/** The login for `target` with its password, or undefined when none was given. */
export function brokerCredentials(
  target: ArazzoMessageTarget,
  policy: BrokerPolicy,
  env: NodeJS.ProcessEnv = process.env
): (ArazzoBrokerLogin & { password: string }) | undefined {
  const found = findBrokerLogin(policy.logins, target);
  if (!found) return undefined;
  const variable = found.login.passwordEnv;
  const password = env[variable];
  if (password === undefined || password === '') {
    // Names the variable, never a value.
    throw new Error(
      `Broker login '${found.key}' reads its password from the environment variable ${variable}, which is not set.`
    );
  }
  return {
    username: found.login.username,
    ...(found.login.mechanism ? { mechanism: found.login.mechanism } : {}),
    password,
  };
}

const SCHEMES = ['kafka:', 'kafkas:', 'mqtt:', 'mqtts:'];

export async function assertBrokerUrlAllowed(rawUrl: string, policy: BrokerPolicy): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    // Never echo the raw URL: it may carry credentials, and errors reach reports.
    throw new Error('The broker URL is not a valid URL.');
  }
  if (!SCHEMES.includes(url.protocol)) {
    throw new Error(`Broker ${url.host} must use ${SCHEMES.join(', ')}.`);
  }
  if (url.username || url.password) {
    throw new Error(
      `Broker ${url.host} URL carries credentials; authenticated brokers are not supported.`
    );
  }
  const result = validateURL(url.toString(), {
    allowedSchemes: SCHEMES,
    allowLocalhost: policy.allowLocalhost,
    allowPrivateIPs: policy.allowPrivateIps === true,
  });
  if (!result.valid) throw new Error(`Broker "${url.host}" rejected: ${result.error}`);
  const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (isIP(hostname) === 0) {
    const records = await lookup(hostname, { all: true, verbatim: true });
    if (records.length === 0) throw new Error(`Broker host ${hostname} did not resolve.`);
    for (const record of records) {
      assertResolvedAddressAllowed(hostname, record.address, {
        allowLocalhost: policy.allowLocalhost,
        allowPrivateLiteralHost: policy.allowPrivateIps === true,
        loopbackNeedsLocalhost: true,
      });
    }
  }
  return url;
}

/** The checks a dial applies to one host: a literal IP here, a name in the guarded lookup. */
function assertLiteralHostAllowed(host: string, policy: BrokerPolicy): void {
  const bare = host.replace(/^\[(.*)\]$/, '$1');
  if (isIP(bare) === 0) return;
  assertResolvedAddressAllowed(bare, bare, {
    allowLocalhost: policy.allowLocalhost,
    allowPrivateLiteralHost: policy.allowPrivateIps === true,
    loopbackNeedsLocalhost: true,
  });
}

/**
 * A `@platformatic/kafka` `socketFactory`: every broker connection (bootstrap
 * and advertised) is dialled here, with literal IPs checked up front and host
 * names resolved through the guarded lookup. The library adds TLS on top.
 */
export function guardedBrokerSocketFactory(policy: BrokerPolicy) {
  const lookup = guardedLookup(policy.allowLocalhost, 'Broker', policy.allowPrivateIps === true);
  return ({ host, port, signal }: { host: string; port: number; signal: AbortSignal }): Socket => {
    assertLiteralHostAllowed(host, policy);
    const options: TcpNetConnectOpts = {
      host,
      port,
      lookup: lookup as TcpNetConnectOpts['lookup'],
      signal,
    };
    return connect(options);
  };
}
