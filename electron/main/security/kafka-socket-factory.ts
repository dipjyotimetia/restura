import * as dns from 'node:dns';
import * as net from 'node:net';
import type { Duplex } from 'node:stream';
import { assertResolvedAddressAllowed } from '@shared/protocol/url-validation';
import { assertKafkaBrokersSafe } from './kafka-broker-guard';
import type { BrokerSecurityPolicy } from './mqtt-broker-guard';
import { settingsProxyForUrl, settleProxy } from './policy-transport';
import { openPlainProxyTunnel } from './proxy-tunnel';

/**
 * Dial-time Kafka broker guard (ADR-0006). `@platformatic/kafka` calls its
 * `socketFactory` for every broker connection — the bootstrap brokers and the
 * brokers the cluster advertises in metadata — and negotiates TLS on top of
 * the plain socket returned here. Each connection gets the same checks as the
 * bootstrap preflight: the string-level guard on `host:port`, then every
 * A/AAAA record of a host name through the lookup the socket dials with, so a
 * bootstrap broker cannot redirect the client to loopback, a private range or
 * the cloud metadata service, and the dial is pinned to the checked answer.
 *
 * A broker the Settings proxy applies to is dialled through it. The proxy
 * resolves the name, so only the string-level guard runs here.
 */

/** A connection the broker guard refused; carries the actionable reason. */
export class KafkaBrokerGuardError extends Error {
  override name = 'KafkaBrokerGuardError';
}

const POLICY_HINT =
  'Kafka brokers, including those the cluster advertises, follow Settings > Security ("Allow localhost" and "Allow private network addresses").';

function messageOf(err: unknown): string {
  return (err as Error).message.replace(/\.$/, '');
}

/** `message` already names the broker; adds the setting that decides it. */
function refused(message: string, cause: unknown): KafkaBrokerGuardError {
  return new KafkaBrokerGuardError(`${message}. ${POLICY_HINT}`, { cause });
}

export type KafkaDnsLookup = typeof dns.lookup;

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number
) => void;

/** The dial's `lookup`: resolves `hostname` and refuses any answer outside `policy`. */
export function guardedKafkaLookup(
  hostname: string,
  hostPort: string,
  policy: BrokerSecurityPolicy,
  lookup: KafkaDnsLookup
): net.LookupFunction {
  return (name, options, callback) => {
    const done = callback as unknown as LookupCallback;
    lookup(
      name,
      options as dns.LookupAllOptions,
      ((error, address, family) => {
        if (error) {
          done(error, address, family);
          return;
        }
        const entries = Array.isArray(address) ? address : [{ address, family }];
        try {
          for (const entry of entries) {
            assertResolvedAddressAllowed(hostname, entry.address, {
              allowLocalhost: policy.allowLocalhost,
              allowPrivateLiteralHost: policy.allowPrivateIPs,
              loopbackNeedsLocalhost: true,
            });
          }
        } catch (err) {
          done(
            refused(`Kafka broker "${hostPort}" rejected: ${messageOf(err)}`, err),
            address,
            family
          );
          return;
        }
        done(null, address, family);
      }) as LookupCallback
    );
  };
}

/** A `@platformatic/kafka` `socketFactory` that applies `policy` to every broker it dials. */
export function guardedKafkaSocketFactory(
  policy: BrokerSecurityPolicy,
  lookup: KafkaDnsLookup = dns.lookup,
  { tlsOnTop = false }: { tlsOnTop?: boolean } = {}
): (options: { host: string; port: number; signal?: AbortSignal }) => net.Socket | Promise<Duplex> {
  return ({ host, port, signal }) => {
    const bare = host.replace(/^\[(.*)\]$/, '$1');
    const hostPort = `${net.isIP(bare) === 6 ? `[${bare}]` : bare}:${port}`;
    try {
      assertKafkaBrokersSafe([hostPort], policy);
    } catch (err) {
      throw refused(messageOf(err), err);
    }
    const dialDirect = (): net.Socket =>
      net.connect({
        host: bare,
        port,
        lookup: guardedKafkaLookup(bare, hostPort, policy, lookup),
        ...(signal ? { signal } : {}),
      });
    const url = new URL(`kafka://${hostPort}`);
    const selected = settingsProxyForUrl(url);
    if (!selected) return dialDirect();
    return settleProxy(selected, url).then((proxy) =>
      proxy ? openPlainProxyTunnel(tlsOnTop, proxy, bare, port, signal) : dialDirect()
    );
  };
}
