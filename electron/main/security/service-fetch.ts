import { selectCertForUrl } from '@shared/protocol/cert-matcher';
import { isLoopbackAddress, isPrivateAddress } from '@shared/protocol/url-validation';
import { getExecutionPolicy } from './execution-policy';
import {
  createClosablePolicyPinnedFetch,
  type PolicyTransportConfig,
  policyConnectOptions,
  resolvePolicyAddress,
  resolvePolicyTransport,
} from './policy-transport';
import { withDefaultCAs } from './proxy-tunnel';
import { type ClosablePinnedFetch, type ResolveOptions, resolveSafeAddress } from './safe-connect';

/**
 * HTTPS the app makes for itself rather than for a request the user composed: AI
 * providers, S3 sync, link imports. It uses the same proxy as a request, with
 * three differences, because the user did not choose these endpoints' TLS:
 *
 *   - certificates are always verified, whatever "Verify SSL certificates" says;
 *   - a custom CA is added to the default roots instead of replacing them;
 *   - a client certificate is presented only when one is configured for the host.
 */
export function resolveServiceTransport(url: string): {
  transport: PolicyTransportConfig;
  tlsOptions: Record<string, unknown>;
} {
  const transport = resolvePolicyTransport({ url, verifySsl: true });
  const hostCert = selectCertForUrl(
    new URL(url),
    getExecutionPolicy().certificates.clientCertificates
  );
  const { ca, ...tlsOptions } = policyConnectOptions({ ...transport, clientCert: hostCert?.cert });
  return {
    transport,
    tlsOptions: typeof ca === 'string' ? { ...tlsOptions, ca: withDefaultCAs(ca) } : tlsOptions,
  };
}

export interface ServiceFetch extends ClosablePinnedFetch {
  /** The address dialled; undefined when a proxy resolves the name. */
  ip: string | undefined;
}

/** SSRF-check `url` and return a fetch locked to its host. */
export async function createServiceFetch(
  url: string,
  options: ResolveOptions
): Promise<ServiceFetch> {
  const { transport, tlsOptions } = resolveServiceTransport(url);
  const host = new URL(url).hostname.replace(/^\[(.*)\]$/, '$1');
  // A model server on this machine or the local network is not behind the proxy.
  const direct =
    options.localRuntime === true && (isLoopbackAddress(host) || isPrivateAddress(host));
  const { proxy, ...rest } = transport;
  const config = direct ? rest : { ...rest, ...(proxy ? { proxy } : {}) };
  const pinned = direct
    ? await resolveSafeAddress(url, options)
    : await resolvePolicyAddress(config, options);
  return { ...createClosablePolicyPinnedFetch(config, pinned, tlsOptions), ip: pinned?.ip };
}
