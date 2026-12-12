import type { AuthProtocol } from '@shared/protocol/auth-capabilities';
import { grpcUnsupportedAuthMessage } from '@shared/protocol/grpc-request-policy';
import { websocketUnsupportedAuthError } from '@shared/protocol/streaming-auth';
import { sseUnsupportedAuthError } from '@/features/sse/lib/sseAuth';
import type { AuthConfig } from '@/types';

/**
 * Why `protocol` can't apply this auth (the request's own or the one it
 * inherits), in the words its send path refuses with, or null when it can
 * (#894). HTTP signs every type, so it never refuses.
 */
export function unsupportedAuthMessage(
  protocol: AuthProtocol,
  auth: AuthConfig | undefined
): string | null {
  switch (protocol) {
    case 'grpc':
      return grpcUnsupportedAuthMessage(auth);
    case 'sse':
      return sseUnsupportedAuthError(auth) ?? null;
    case 'websocket':
      return websocketUnsupportedAuthError(auth) ?? null;
    case 'http':
      return null;
  }
}
