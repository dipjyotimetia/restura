import type { AuthProtocol } from '@shared/protocol/auth-capabilities';
import { grpcUnsupportedAuthMessage } from '@shared/protocol/grpc-request-policy';
import { websocketUnsupportedAuthError } from '@shared/protocol/streaming-auth';
import { sseUnsupportedAuthError } from '@/features/sse/lib/sseAuth';
import { hasCapability } from '@/lib/shared/capabilityHere';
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
      // AWS SigV4 is signed by desktop main (#1098); the web relays can't.
      return grpcUnsupportedAuthMessage(auth, { signsSigV4: hasCapability('grpc.auth.sigv4') });
    case 'sse':
      return sseUnsupportedAuthError(auth) ?? null;
    case 'websocket':
      return websocketUnsupportedAuthError(auth) ?? null;
    case 'http':
      return null;
  }
}
