/**
 * Host-dependent transport selection for desktop HTTP: proxy (with bypass
 * list), client certificate and CA, for the URL the user sent and for every
 * redirect hop the shared follower takes.
 */

import { selectCertForUrl } from '@shared/protocol/cert-matcher';
import { isProxyBypassed } from '@shared/protocol/proxy-bypass';
import {
  assertExecutionPolicyReady,
  type ExecutionPolicy,
  getExecutionPolicy,
} from '../security/execution-policy';
import { settingsProxyConfigured, settingsProxyForUrl } from '../security/policy-transport';
import type { HttpRequestConfig } from './http-handler';

type ConfiguredProxy = NonNullable<HttpRequestConfig['proxy']>;

/** An explicit (IPC) proxy, or undefined when `url`'s host is on its bypass list. */
function explicitProxyForUrl(proxy: ConfiguredProxy, url: URL): ConfiguredProxy | undefined {
  return 'bypassList' in proxy &&
    proxy.bypassList &&
    isProxyBypassed(url.hostname, proxy.bypassList)
    ? undefined
    : proxy;
}

/** The host-dependent transport inputs: re-selected for every redirect hop. */
export type HopTransport = Pick<
  HttpRequestConfig,
  'proxy' | 'proxyDecided' | 'clientCert' | 'caCert'
>;

/**
 * The proxy for `url`: the per-request one, else the Settings one. When either
 * is configured the choice is final (`proxyDecided`), so a host on its bypass
 * list connects directly rather than through an `HTTP(S)_PROXY` variable.
 */
function selectProxy(
  explicit: ConfiguredProxy | undefined,
  url: URL,
  policy: ExecutionPolicy
): Pick<HttpRequestConfig, 'proxy' | 'proxyDecided'> {
  return {
    proxy: explicit ? explicitProxyForUrl(explicit, url) : settingsProxyForUrl(url),
    proxyDecided: explicit
      ? explicit.enabled && !('host' in explicit && !explicit.host)
      : settingsProxyConfigured(policy.proxy),
  };
}

/**
 * Per-hop transport for followed redirects. The request config is folded for
 * the URL the user sent (resolveHttpExecutionPolicy), so a hop on that same
 * origin keeps it (undefined here). A hop on another origin re-selects from
 * the policy for its own host, with the same precedence minus the per-request
 * overrides: domain-scoped certs matched for the hop, then the global cert —
 * an explicit per-request client cert / CA belongs to the initial origin and
 * is never presented to the redirect target. The explicit proxy's bypass list
 * (or the policy proxy's) is evaluated against the hop's host, so a bypassed
 * origin that redirects to an external host still goes through the proxy.
 */
export function createHopTransportResolver(
  explicitProxy: ConfiguredProxy | undefined,
  initialUrl: string
): (hop: URL) => HopTransport | undefined {
  const initialOrigin = new URL(initialUrl).origin;
  return (hop) => {
    if (hop.origin === initialOrigin) return undefined;
    const policy = getExecutionPolicy();
    const hostClientCert = selectCertForUrl(hop, policy.certificates.clientCertificates);
    const hostCaCert = selectCertForUrl(hop, policy.certificates.caCertificates);
    return {
      ...selectProxy(explicitProxy, hop, policy),
      clientCert: hostClientCert?.cert ?? policy.certificates.clientCert,
      caCert: hostCaCert ? { pem: hostCaCert.pem } : policy.certificates.caCert,
    };
  };
}

/**
 * Fill the acknowledged desktop execution policy into an HTTP request after
 * its target URL is known. IPC-provided values are intentional per-request
 * overrides, so they always win over policy defaults.
 *
 * The returned fields are consumed directly by executeHttpProxy, Undici, and
 * the SOCKS dispatcher; keeping the fold here prevents a renderer bypass from
 * silently falling back to direct/default transport settings.
 */
export function resolveHttpExecutionPolicy(config: HttpRequestConfig): HttpRequestConfig {
  assertExecutionPolicyReady();
  const policy = getExecutionPolicy();
  const url = new URL(config.url);
  const hostClientCert = selectCertForUrl(url, policy.certificates.clientCertificates);
  const hostCaCert = selectCertForUrl(url, policy.certificates.caCertificates);

  return {
    ...config,
    timeout: config.timeout ?? policy.timeout,
    ...selectProxy(config.proxy, url, policy),
    verifySsl: config.verifySsl ?? policy.tls.verifySsl,
    clientCert: config.clientCert ?? hostClientCert?.cert ?? policy.certificates.clientCert,
    caCert: config.caCert ?? (hostCaCert ? { pem: hostCaCert.pem } : policy.certificates.caCert),
    serverCipherOrder: config.serverCipherOrder ?? policy.tls.serverCipherOrder,
    minTlsVersion: config.minTlsVersion ?? policy.tls.minTlsVersion,
    cipherSuites: config.cipherSuites ?? policy.tls.cipherSuites,
  };
}
