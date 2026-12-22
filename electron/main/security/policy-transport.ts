import { isIP } from 'node:net';
import type * as tls from 'node:tls';
import { selectCertForUrl } from '@shared/protocol/cert-matcher';
import { isProxyBypassed } from '@shared/protocol/proxy-bypass';
import { validateURL } from '@shared/protocol/url-validation';
import {
  Agent,
  ProxyAgent,
  type RequestInit as UndiciRequestInit,
  fetch as undiciFetch,
} from 'undici';
import { resolveEnvProxy } from './env-proxy';
import {
  assertExecutionPolicyReady,
  type ExecutionPolicy,
  getExecutionPolicy,
} from './execution-policy';
import {
  explainProxiedFetchError,
  type ProxyEndpoint,
  proxiedUndiciConnector,
  proxyTlsOptions,
  proxyUri,
  type TunnelTarget,
} from './proxy-tunnel';
import { proxyBasicToken } from './required-secret';
import {
  type ClosablePinnedFetch,
  createClosablePinnedFetch,
  type ResolveOptions,
  resolveSafeAddress,
  type SafeAddress,
} from './safe-connect';
import { createSecureLookup } from './socks-tunnel';
import { tlsGroupOptions } from './tls-groups';
import { buildTlsClientMaterial } from './tls-material';

export interface PolicyTransportProxy extends ProxyEndpoint {
  enabled: boolean;
}

export interface PolicyTransportConfig {
  url: string;
  timeout?: number;
  proxy?: PolicyTransportProxy;
  verifySsl?: boolean;
  clientCert?: { pfx?: string; cert?: string; key?: string; passphrase?: unknown };
  caCert?: { pem: string };
  serverCipherOrder?: boolean;
  minTlsVersion?: 'TLSv1' | 'TLSv1.1' | 'TLSv1.2' | 'TLSv1.3';
  cipherSuites?: string;
}

const TLS_SCHEMES = new Set(['https:', 'wss:', 'grpcs:']);

/** The Settings proxy for `url`, or undefined when it is off or bypasses the host. */
export function settingsProxyForUrl(
  url: URL
): (PolicyTransportProxy & Pick<ExecutionPolicy['proxy'], 'auth'>) | undefined {
  const proxy = getExecutionPolicy().proxy;
  if (!proxy.enabled || proxy.type === 'none' || !proxy.host) return undefined;
  if (isProxyBypassed(url.hostname, proxy.bypassList)) return undefined;
  return {
    enabled: true,
    type: proxy.type,
    host: proxy.host,
    port: proxy.port,
    ...(proxy.auth ? { auth: proxy.auth } : {}),
  };
}

/**
 * The proxy for an HTTP-derived connection: the Settings proxy, else the
 * `HTTP(S)_PROXY` / `NO_PROXY` environment, as the HTTP handler does. An
 * enabled Settings proxy decides alone (a bypassed host goes direct).
 */
export function proxyForUrl(url: URL): PolicyTransportProxy | undefined {
  const settings = getExecutionPolicy().proxy;
  if (settings.enabled && settings.type !== 'none' && settings.host) {
    return settingsProxyForUrl(url);
  }
  const env = resolveEnvProxy(url);
  return env ? { enabled: true, ...env } : undefined;
}

/**
 * Applies the acknowledged desktop connection policy to an HTTP-derived
 * protocol. IPC-provided transport fields always remain deliberate overrides.
 */
export function resolvePolicyTransport<T extends PolicyTransportConfig>(
  config: T
): T & PolicyTransportConfig & Required<Pick<PolicyTransportConfig, 'timeout' | 'verifySsl'>> {
  assertExecutionPolicyReady();
  const policy = getExecutionPolicy();
  const url = new URL(config.url);
  const hostClientCert = selectCertForUrl(url, policy.certificates.clientCertificates);
  const hostCaCert = selectCertForUrl(url, policy.certificates.caCertificates);

  return {
    ...config,
    timeout: config.timeout ?? policy.timeout,
    proxy: config.proxy ?? proxyForUrl(url),
    verifySsl: config.verifySsl ?? policy.tls.verifySsl,
    clientCert: config.clientCert ?? hostClientCert?.cert ?? policy.certificates.clientCert,
    caCert: config.caCert ?? (hostCaCert ? { pem: hostCaCert.pem } : policy.certificates.caCert),
    serverCipherOrder: config.serverCipherOrder ?? policy.tls.serverCipherOrder,
    minTlsVersion: config.minTlsVersion ?? policy.tls.minTlsVersion,
    cipherSuites: config.cipherSuites ?? policy.tls.cipherSuites,
  };
}

/** The proxy this connection goes through, if any. */
export function activeProxy(
  config: Pick<PolicyTransportConfig, 'proxy'>
): PolicyTransportProxy | undefined {
  const proxy = config.proxy;
  return proxy?.enabled && proxy.host ? proxy : undefined;
}

/** Where a tunnel for `url` leads. */
export function tunnelTarget(url: string): TunnelTarget {
  const parsed = new URL(url);
  const secure = TLS_SCHEMES.has(parsed.protocol);
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : secure ? 443 : 80,
    secure,
  };
}

/**
 * URL-level SSRF guard for a target whose name the proxy resolves. Judges only
 * scheme and host, and (like {@link resolveSafeAddress}) lets a private IP
 * literal through when either network toggle is on.
 */
export function assertProxiedUrlAllowed(
  url: string,
  options: Pick<ResolveOptions, 'allowLocalhost' | 'allowPrivateIPs' | 'allowedSchemes'>
): void {
  const { protocol, host, hostname } = new URL(url);
  const literal = isIP(hostname.replace(/^\[(.*)\]$/, '$1')) !== 0;
  const checked = validateURL(`${protocol}//${host}/`, {
    allowLocalhost: options.allowLocalhost,
    allowPrivateIPs: options.allowPrivateIPs === true || (literal && options.allowLocalhost),
    ...(options.allowedSchemes ? { allowedSchemes: options.allowedSchemes } : {}),
  });
  if (!checked.valid) throw new Error(checked.error ?? 'URL rejected by policy');
}

/**
 * The SSRF check before a dial. A direct connection resolves the host once,
 * validates every record and returns the address to pin. Through a proxy the
 * proxy resolves the name (local DNS often cannot, on a closed network), so
 * only the URL is checked and there is nothing to pin: undefined.
 */
export async function resolvePolicyAddress(
  config: Pick<PolicyTransportConfig, 'url' | 'proxy'>,
  options: ResolveOptions
): Promise<SafeAddress | undefined> {
  if (!activeProxy(config)) return resolveSafeAddress(config.url, options);
  assertProxiedUrlAllowed(config.url, options);
  return undefined;
}

/** TLS connect options derived from the resolved policy (CA, client cert, min TLS, ciphers). */
export function policyConnectOptions(config: PolicyTransportConfig): Record<string, unknown> {
  return {
    rejectUnauthorized: config.verifySsl,
    ...tlsGroupOptions(),
    ...buildTlsClientMaterial(config),
    ...(config.serverCipherOrder ? { honorCipherOrder: true } : {}),
    ...(config.minTlsVersion ? { minVersion: config.minTlsVersion } : {}),
    ...(config.cipherSuites ? { ciphers: config.cipherSuites } : {}),
  };
}

function proxyDispatcher(
  proxy: PolicyTransportProxy,
  target: TunnelTarget,
  tlsOptions: Record<string, unknown>
): Agent | ProxyAgent {
  if (proxy.type === 'socks4' || proxy.type === 'socks5') {
    return new Agent({
      connect: proxiedUndiciConnector(proxy, target, tlsOptions as tls.ConnectionOptions),
    });
  }
  const token = proxyBasicToken(proxy.auth);
  return new ProxyAgent({
    uri: proxyUri(proxy),
    ...(token ? { token } : {}),
    proxyTls: { ...proxyTlsOptions(proxy), lookup: createSecureLookup(proxy.host, true, true) },
    requestTls: tlsOptions as ProxyAgent.Options['requestTls'],
  });
}

/** A fetch locked to one host, sent through the proxy. */
function createClosableProxiedFetch(
  proxy: PolicyTransportProxy,
  url: string,
  tlsOptions: Record<string, unknown>
): ClosablePinnedFetch {
  const target = tunnelTarget(url);
  const dispatcher = proxyDispatcher(proxy, target, tlsOptions);
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // Same contract as the pinned lookup of a direct connection: only the host
    // that passed the SSRF check may be reached.
    const requested = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      .hostname;
    if (requested !== target.host) {
      throw new Error(
        `proxied connection refused unexpected hostname "${requested}" (expected "${target.host}")`
      );
    }
    try {
      return (await undiciFetch(
        input as Parameters<typeof undiciFetch>[0],
        { ...(init as UndiciRequestInit | undefined), dispatcher } as UndiciRequestInit
      )) as unknown as Response;
    } catch (error) {
      throw explainProxiedFetchError(error);
    }
  }) as typeof globalThis.fetch;
  return { fetch: fetchImpl, close: () => dispatcher.close() };
}

/**
 * A fetch for one host that applies the resolved policy: through the proxy when
 * one applies, else dialling `pinned`. `close()` releases its connections.
 */
export function createClosablePolicyPinnedFetch(
  config: PolicyTransportConfig,
  pinned: SafeAddress | undefined,
  tlsOptions: Record<string, unknown> = policyConnectOptions(config)
): ClosablePinnedFetch {
  const proxy = activeProxy(config);
  if (proxy) return createClosableProxiedFetch(proxy, config.url, tlsOptions);
  // Fail closed: a direct connection never dials an address nobody validated.
  if (!pinned) throw new Error('Direct connection has no validated address to dial');
  return createClosablePinnedFetch(pinned.host, pinned.ip, tlsOptions);
}

/** {@link createClosablePolicyPinnedFetch} for callers that live as long as the app session. */
export function createPolicyPinnedFetch(
  config: PolicyTransportConfig,
  pinned: SafeAddress | undefined
): typeof globalThis.fetch {
  return createClosablePolicyPinnedFetch(config, pinned).fetch;
}
