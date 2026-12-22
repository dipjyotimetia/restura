import { type PolicyTransportConfig, resolvePolicyTransport } from '../security/policy-transport';

/**
 * TLS settings for a gRPC dial over `https://` / `grpcs://`. Mirrors the HTTP
 * handler so a self-signed, private-CA, or mTLS gRPC server is reachable from
 * desktop. Mapped onto Node's http2/tls options by the connect-node transport
 * builder (see grpc-transport.ts).
 */
export type GrpcTlsConfig = Pick<
  PolicyTransportConfig,
  'verifySsl' | 'clientCert' | 'caCert' | 'serverCipherOrder' | 'minTlsVersion' | 'cipherSuites'
>;

type GrpcPolicyInput = Pick<PolicyTransportConfig, 'url' | 'verifySsl' | 'clientCert' | 'caCert'>;

/** The TLS half of a resolved call config, for the transport builder. */
export function grpcTlsConfig(config: GrpcTlsConfig): GrpcTlsConfig {
  return {
    verifySsl: config.verifySsl,
    clientCert: config.clientCert,
    caCert: config.caCert,
    serverCipherOrder: config.serverCipherOrder,
    minTlsVersion: config.minTlsVersion,
    cipherSuites: config.cipherSuites,
  };
}

/**
 * Fold the acknowledged policy into an outbound unary or streaming gRPC call.
 * Request values remain deliberate overrides; absent fields inherit the
 * URL-scoped certificate choice and global timeout/TLS defaults. The proxy is
 * chosen with the address (`resolveGrpcDialAddress`), so it is not kept here.
 */
export function resolveGrpcExecutionPolicy<T extends GrpcPolicyInput & { timeoutMs?: number }>(
  config: T
): T & GrpcTlsConfig & { timeoutMs: number; verifySsl: boolean } {
  const { timeout, proxy: _proxy, ...resolved } = resolvePolicyTransport<T>(config);
  return {
    ...(resolved as T),
    ...grpcTlsConfig(resolved),
    verifySsl: resolved.verifySsl,
    timeoutMs: config.timeoutMs ?? timeout,
  };
}

/** Reflection is a gRPC dial too, but its IPC contract names the deadline `timeout`. */
export function resolveGrpcReflectionExecutionPolicy<
  T extends GrpcPolicyInput & { timeout?: number },
>(config: T): T & GrpcTlsConfig & { timeout: number; verifySsl: boolean } {
  const { proxy: _proxy, ...resolved } = resolvePolicyTransport<T>(config);
  return resolved as T & GrpcTlsConfig & { timeout: number; verifySsl: boolean };
}
