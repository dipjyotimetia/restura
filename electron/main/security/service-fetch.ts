import { Agent as HttpsAgent } from 'node:https';
import * as tls from 'node:tls';
import { selectCertForUrl } from '@shared/protocol/cert-matcher';
import { isLoopbackAddress, isPrivateAddress } from '@shared/protocol/url-validation';
import { getExecutionPolicy } from './execution-policy';
import {
  createClosablePolicyPinnedFetch,
  type PolicyTransportConfig,
  policyConnectOptions,
  resolvePolicyAddress,
  resolvePolicyTransport,
  settleProxy,
  tunnelTarget,
} from './policy-transport';
import { bracket, proxiedCreateConnection, tlsIdentity, withDefaultCAs } from './proxy-tunnel';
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

/**
 * The same transport for an official SDK, which picks its own hosts (the secret
 * store, the sign-in service): each connection goes through the proxy that
 * applies to its host, or directly. Certificates are always verified.
 */
export function createServiceAgent(): HttpsAgent {
  const agent = new HttpsAgent();
  const connect = async (
    options: { host: string; port: number },
    callback: Parameters<ReturnType<typeof proxiedCreateConnection>>[1]
  ): Promise<void> => {
    const url = `https://${bracket(options.host)}:${options.port || 443}`;
    const { transport, tlsOptions } = resolveServiceTransport(url);
    const proxy = await settleProxy(transport.proxy, new URL(url));
    if (proxy) {
      proxiedCreateConnection(proxy, tunnelTarget(url), tlsOptions)(options, callback);
      return;
    }
    const socket = tls.connect({
      ...tlsOptions,
      ...tlsIdentity(options.host),
      port: options.port || 443,
    });
    const failed = (error: Error): void => callback(error, undefined as never);
    socket.once('error', failed);
    socket.once('secureConnect', () => {
      socket.off('error', failed);
      callback(null, socket);
    });
  };
  agent.createConnection = ((options, callback) => {
    connect(options as { host: string; port: number }, callback as never).catch((error) =>
      callback?.(error as Error, undefined as never)
    );
    return undefined;
  }) as typeof agent.createConnection;
  return agent;
}

/**
 * Options that send an AWS credential provider's own calls (STS, SSO) through
 * the proxy. Both keys: a profile with a web identity ignores
 * `clientConfig`, and the others prefer it.
 */
export function awsSignInOptions() {
  const clientConfig = { requestHandler: { httpsAgent: createServiceAgent() } };
  return { clientConfig, parentClientConfig: clientConfig };
}
