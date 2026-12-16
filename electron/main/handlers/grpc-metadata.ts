import { normalizeBinaryMetadata } from '@shared/protocol/grpc-request-policy';
import type { GrpcRequestConfig } from '../ipc/ipc-validators';
import { applyNonSignAtWireAuth } from '../security/auth-applier';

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

/**
 * Merge handle-backed auth (WSSE included, #1098) into the gRPC metadata: the
 * renderer drops SecretRef-handle credentials, so we resolve them here via the
 * OS keychain and add lowercase metadata keys (gRPC's canonical form).
 * api-key `in:'query'` placement has no meaning for gRPC, so params are dropped.
 */
export function mergeMainSideAuth(
  metadata: Record<string, string>,
  auth: GrpcRequestConfig['auth']
): Record<string, string> {
  if (!auth) return metadata;
  const { headers } = applyNonSignAtWireAuth(auth as Parameters<typeof applyNonSignAtWireAuth>[0], {
    basicRequiresUsername: true,
    signWsse: true,
  });
  if (Object.keys(headers).length === 0) return metadata;
  const merged = { ...metadata };
  for (const [k, v] of Object.entries(headers)) merged[k.toLowerCase()] = v;
  // A main-resolved credential on a `-bin` key travels base64 like any other.
  return normalizeBinaryMetadata(merged);
}
