import { lookup } from 'node:dns/promises';
import { connect, isIP, type Socket, type TcpNetConnectOpts } from 'node:net';
import type { ArazzoBrokerLogin, ArazzoBrokerTls } from '@shared/arazzo/broker-login';
import { type EnvProxy, isEnvProxyBypassed } from '@shared/protocol/env-proxy';
import { assertResolvedAddressAllowed, validateURL } from '@shared/protocol/url-validation';
import { openProxyTunnel } from '../envProxy';
import { guardedLookup } from '../undiciFetcher';

/**
 * SSRF guard for the brokers Arazzo message steps reach (Kafka, MQTT), with
 * the same policy as the CLI's HTTP path: cloud metadata always refused,
 * loopback only with `--allow-localhost`, private ranges only with
 * `--allow-private-ips`. The string check runs first, then every A/AAAA
 * record of a host name is checked (the CLI side of Electron's
 * `broker-dns-guard.ts`). MQTT dials the vetted IP (as Electron does), and Kafka
 * dials every connection, including the advertised brokers it learns from
 * cluster metadata, through {@link guardedBrokerSocketFactory}, so a
 * bootstrap broker cannot redirect the client to an internal address.
 */
export interface BrokerPolicy {
  allowLocalhost: boolean;
  allowPrivateIps?: boolean;
  /** `--broker-auth` logins keyed by `<source>.<server>` or `<source>`. */
  logins?: Readonly<Record<string, CliBrokerLogin>>;
  /** `--broker-tls` files keyed the same way, looked up apart from `logins`. */
  tls?: Readonly<Record<string, CliBrokerTls>>;
  /** `--broker-proxy`: every broker is dialled through it, except `NO_PROXY` hosts. */
  proxy?: EnvProxy;
}

/**
 * A `--broker-auth` login. Secrets stay in the environment: `passwordEnv`
 * names the variable holding the PLAIN / SCRAM / MQTT password or the
 * OAUTHBEARER token, read when the broker is dialled. AWS MSK IAM has none.
 */
export interface CliBrokerLogin extends Omit<ArazzoBrokerLogin, 'tls'> {
  passwordEnv?: string;
}

/** `--broker-tls` files; `passphraseEnv` names the variable holding the key passphrase. */
export interface CliBrokerTls extends ArazzoBrokerTls {
  passphraseEnv?: string;
}

const SCHEMES = ['kafka:', 'kafkas:', 'mqtt:', 'mqtts:'];

export async function assertBrokerUrlAllowed(rawUrl: string, policy: BrokerPolicy): Promise<URL> {
  return (await resolveBrokerUrl(rawUrl, policy)).url;
}

function assertBrokerNameAllowed(url: URL, policy: BrokerPolicy): void {
  const result = validateURL(url.toString(), {
    allowedSchemes: SCHEMES,
    allowLocalhost: policy.allowLocalhost,
    allowPrivateIPs: policy.allowPrivateIps === true,
  });
  if (!result.valid) throw new Error(`Broker "${url.host}" rejected: ${result.error}`);
}

/**
 * {@link assertBrokerUrlAllowed} plus the vetted address to dial: the literal
 * IP, or the first checked A/AAAA record. A client that cannot take a guarded
 * `lookup` (mqtt.js drops it on plain `mqtt://`) dials this IP instead of
 * resolving the name a second time.
 */
export async function resolveBrokerUrl(
  rawUrl: string,
  policy: BrokerPolicy
): Promise<{ url: URL; hostname: string; ip: string; proxy?: EnvProxy }> {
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
  assertBrokerNameAllowed(url, policy);
  const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1');
  const proxy = brokerProxyFor(url, policy);
  // The proxy resolves the name; local DNS often cannot.
  if (proxy) return { url, hostname, ip: hostname, proxy };
  if (isIP(hostname) !== 0) return { url, hostname, ip: hostname };
  const records = await lookup(hostname, { all: true, verbatim: true });
  const first = records[0];
  if (first === undefined) throw new Error(`Broker host ${hostname} did not resolve.`);
  for (const record of records) {
    assertResolvedAddressAllowed(hostname, record.address, {
      allowLocalhost: policy.allowLocalhost,
      allowPrivateLiteralHost: policy.allowPrivateIps === true,
      loopbackNeedsLocalhost: true,
    });
  }
  return { url, hostname, ip: first.address };
}

/** The proxy for a broker, if any. The usual `NO_PROXY` exceptions apply. */
function brokerProxyFor(url: URL, { proxy }: BrokerPolicy): EnvProxy | undefined {
  return proxy && !isEnvProxyBypassed(url, process.env) ? proxy : undefined;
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
  return ({
    host,
    port,
    signal,
  }: {
    host: string;
    port: number;
    signal: AbortSignal;
  }): Socket | Promise<Socket> => {
    assertLiteralHostAllowed(host, policy);
    const bare = host.replace(/^\[(.*)\]$/, '$1');
    const url = new URL(`kafka://${isIP(bare) === 6 ? `[${bare}]` : bare}:${port}`);
    const proxy = brokerProxyFor(url, policy);
    if (proxy) {
      assertBrokerNameAllowed(url, policy);
      return openProxyTunnel(proxy, { hostname: bare, port }, { signal });
    }
    const options: TcpNetConnectOpts = {
      host,
      port,
      lookup: lookup as TcpNetConnectOpts['lookup'],
      signal,
    };
    return connect(options);
  };
}
