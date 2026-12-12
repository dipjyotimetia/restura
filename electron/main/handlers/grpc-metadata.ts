/**
 * Request metadata for a connect-node call. A function is called once per
 * transport attempt, so credentials signed per call (WSSE UsernameToken, #1098)
 * get a fresh nonce and timestamp when a native gRPC attempt the peer refused
 * is retried over Connect (ADR-0016: sign at the wire, per upstream request).
 */
export type ConnectMetadata = Record<string, string> | (() => Record<string, string>);

export function attemptMetadata(metadata: ConnectMetadata): Record<string, string>;
export function attemptMetadata(
  metadata: ConnectMetadata | undefined
): Record<string, string> | undefined;
export function attemptMetadata(
  metadata: ConnectMetadata | undefined
): Record<string, string> | undefined {
  return typeof metadata === 'function' ? metadata() : metadata;
}
