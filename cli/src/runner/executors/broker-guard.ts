import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { assertResolvedAddressAllowed, validateURL } from '@shared/protocol/url-validation';

/**
 * SSRF guard for the brokers Arazzo message steps reach (Kafka, MQTT), with
 * the same policy as the CLI's HTTP path: cloud metadata always refused,
 * loopback only with `--allow-localhost`, private ranges only with
 * `--allow-private-ips`. The string check runs first, then every A/AAAA
 * record of a host name is checked (the CLI side of Electron's
 * `broker-dns-guard.ts`). MQTT also dials through the guarded lookup;
 * `@platformatic/kafka` resolves again in its own socket code and discovers
 * advertised brokers from cluster metadata, which this does not re-check
 * (the ADR-0006 residual the desktop client shares).
 */
export interface BrokerPolicy {
  allowLocalhost: boolean;
  allowPrivateIps?: boolean;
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
