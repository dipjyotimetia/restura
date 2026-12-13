import { grpcUnsupportedAuthMessage as sharedGrpcUnsupportedAuthMessage } from '@shared/protocol/grpc-request-policy';
import type { GrpcWsseCredential } from '@shared/protocol/grpc-schema';
import { wsseMetadata } from '@shared/protocol/wsse-header';
import { isExternalSecretRef, isSecretHandle, unwrapSecret } from '@shared/secrets/secret-ref';
import { buildAuthCredential } from '@/features/auth/lib/buildAuthCredential';
import { hasCapability } from '@/lib/shared/capabilityHere';
import type { AuthConfig } from '@/types';

/**
 * gRPC auth shaping (#894, #1098): which credentials a call carries as
 * metadata, which the desktop main process applies, and the inline WSSE
 * credential a relay builds the `x-wsse` header from at the wire (ADR-0016).
 */

/**
 * User-facing reason a gRPC call can't apply this auth (#900), or `null` when
 * the auth type is supported. The policy lives in
 * `shared/protocol/grpc-request-policy.ts` so the CLI enforces the same block.
 * AWS SigV4 is signed by the desktop main process (#1098); the web relays
 * can't sign it, so it is refused there.
 */
export function grpcUnsupportedAuthMessage(auth: AuthConfig): string | null {
  return sharedGrpcUnsupportedAuthMessage(auth, { signsSigV4: hasCapability('grpc.auth.sigv4') });
}

// Auth to Metadata Converter
//
// Credential shaping (Basic / Bearer / API-Key / OAuth2) is delegated to the cross-protocol helper at
// `features/auth/lib/buildAuthCredential` so gRPC and HTTP can't drift. The gRPC
// flavour uses lowercase keys (canonical for HTTP/2 metadata) and requires BOTH
// username AND password for Basic auth.
// Sign-at-wire / challenge types (`GRPC_UNSUPPORTED_AUTH`, shared policy) produce no
// metadata; `prepareGrpcRequest` blocks the send for them instead. API-key in
// `query` mode is dropped on the floor for gRPC (no URL query string in the
// metadata frame) — matched by returning only `headers`.
const GRPC_CREDENTIAL_OPTIONS = {
  headerCase: 'lower',
  basicRequiresPassword: true,
} as const;
export function buildAuthMetadata(auth: AuthConfig): Record<string, string> {
  if (grpcUnsupportedAuthMessage(auth)) return {};
  const credential = buildAuthCredential(auth, GRPC_CREDENTIAL_OPTIONS);
  // SecretRef-handle credentials resolve to empty headers here (the renderer
  // can't read handle plaintext). On Electron they're resolved main-side by
  // the gRPC IPC handler — see `grpcAuthNeedsMainSideApply` / the `auth`
  // field threaded into the startStream/request payloads. The web path
  // rejects them up front (handles are desktop-only).
  return { ...credential.headers };
}

/**
 * Human-readable preview of the auth metadata a gRPC call will carry, with
 * credential values truncated. Unsupported auth types (#900) explain why
 * nothing is sent instead of claiming no auth is configured.
 */
export function describeGrpcAuthMetadata(auth: AuthConfig): string {
  const unsupported = grpcUnsupportedAuthMessage(auth);
  if (unsupported) return unsupported;
  const authMetadata = buildAuthMetadata(auth);
  if (grpcWsseCredential(auth) || grpcMainSideAuth(auth)?.type === 'wsse') {
    return 'x-wsse: WSSE UsernameToken, built fresh for each call';
  }
  if (auth.type === 'aws-signature') {
    return 'authorization, x-amz-date, x-amz-content-sha256: AWS SigV4 (unsigned payload), signed for each call by the desktop app';
  }
  if (Object.keys(authMetadata).length === 0) return 'No authentication configured';
  return Object.entries(authMetadata)
    .map(([key, value]) => {
      const maskedValue =
        key.includes('authorization') || key.includes('password')
          ? `${value.substring(0, 10)}...`
          : value;
      return `${key}: ${maskedValue}`;
    })
    .join('\n');
}

/**
 * True when this auth descriptor carries a SecretRef handle the renderer cannot
 * resolve (ADR-0007). Electron threads the descriptor through IPC so the main
 * process resolves it via the OS keychain; web rejects it.
 */
export function grpcAuthNeedsMainSideApply(auth: AuthConfig): boolean {
  // SigV4 is always signed main-side, per transport attempt (#1098). The web
  // has no main side: the shared policy refuses it there with its own reason.
  if (auth.type === 'aws-signature')
    return hasCapability('grpc.auth.sigv4') && Boolean(auth.awsSignature);
  if (auth.type === 'wsse') {
    const password = auth.wsse?.password;
    return (
      Boolean(auth.wsse?.username) && (isSecretHandle(password) || isExternalSecretRef(password))
    );
  }
  return buildAuthCredential(auth, GRPC_CREDENTIAL_OPTIONS).requiresMainSideApply === true;
}

/**
 * Inline WSSE credentials (#1098). The renderer never builds the UsernameToken:
 * the backend that dials the call (Worker relay, Electron main, CLI) builds a
 * fresh `x-wsse` header per upstream call (ADR-0016). Undefined for other auth,
 * without a username, and for a handle-backed password (main resolves that).
 */
export function grpcWsseCredential(auth: AuthConfig): GrpcWsseCredential | undefined {
  if (auth.type !== 'wsse' || !auth.wsse?.username) return undefined;
  const { username, password, passwordType } = auth.wsse;
  if (isSecretHandle(password) || isExternalSecretRef(password)) return undefined;
  return { username, password: unwrapSecret(password), ...(passwordType ? { passwordType } : {}) };
}

/**
 * The auth descriptor the desktop main process applies to a gRPC call: a
 * handle-backed credential the renderer can't read, and any WSSE, which main
 * signs per call (#1098). Undefined when the renderer's metadata already carries it.
 */
export function grpcMainSideAuth(auth: AuthConfig): AuthConfig | undefined {
  if (grpcAuthNeedsMainSideApply(auth)) return auth;
  return grpcWsseCredential(auth) ? auth : undefined;
}

/** `{ wsse }` for a relay spec when the auth is inline WSSE (#1098), else `{}`. */
export function withWsse(auth: AuthConfig): { wsse?: GrpcWsseCredential } {
  const wsse = grpcWsseCredential(auth);
  return wsse ? { wsse } : {};
}

/**
 * Auth metadata for a call the browser dials directly (web server-streaming).
 * The browser is the wire there, so it builds the WSSE UsernameToken itself,
 * once for that one call (#1098, ADR-0016).
 */
export function browserDirectGrpcAuthMetadata(auth: AuthConfig): Record<string, string> {
  return { ...buildAuthMetadata(auth), ...wsseMetadata(grpcWsseCredential(auth)) };
}

/**
 * The web path dials the upstream directly, so a stored secret handle can't be
 * resolved there (the Electron IPC path resolves it main-side). Refuse clearly
 * instead of sending an unauthenticated stream.
 */
export function assertBrowserCanReadGrpcAuth(auth: AuthConfig): void {
  if (!grpcAuthNeedsMainSideApply(auth)) return;
  throw new Error(
    'This credential uses a stored secret handle. Server-streaming uses a direct ' +
      'connection that cannot read it — switch the credential to an inline value.'
  );
}
