import { ConnectError } from '@connectrpc/connect';
import { dropReservedReflectionMetadata } from '@shared/protocol/grpc-reflection-proxy';
import { sanitizeRequestHeaders } from '@shared/protocol/header-policy';
import { ipcMain } from 'electron';
import { IPC } from '../../shared/channels';
import {
  createValidatedHandler,
  type ReflectionIpcConfig,
  ReflectionIpcConfigSchema,
} from '../ipc/ipc-validators';
import { materializeExternalProtocolAuth } from '../security/external-secret-materializer';
import { executeConnectReflection, resolveGrpcDialAddress } from './grpc-connect';
import { grpcTlsConfig, resolveGrpcReflectionExecutionPolicy } from './grpc-credentials';
import { mergeMainSideAuth } from './grpc-metadata';
import { callFailureText, sanitizeErrorMessage } from './grpc-response-utils';
import { grpcSigV4Interceptors } from './grpc-sigv4-interceptor';

/** The subset of ServerReflectionResponse the renderer consumes. */
interface RawReflectionResponse {
  listServicesResponse?: { service: Array<{ name: string }> };
  fileDescriptorResponse?: { fileDescriptorProto: string[] };
  errorResponse?: { errorCode: number; errorMessage: string };
}

/** Parse a gRPC reflection target into `host:port` + TLS flag. */
export function parseTargetAddress(url: string): { address: string; useTls: boolean } {
  const withScheme = url.includes('://') ? url : `grpc://${url}`;
  const parsed = new URL(withScheme);
  // `grpcs:` is the standard gRPC TLS scheme — treat it as TLS (and default to 443).
  const useTls = parsed.protocol === 'https:' || parsed.protocol === 'grpcs:';
  const port = parsed.port || (useTls ? '443' : '80');
  return { address: `${parsed.hostname}:${port}`, useTls };
}

async function sendReflectionRequest(config: ReflectionIpcConfig): Promise<RawReflectionResponse> {
  let policyConfig: ReturnType<typeof resolveGrpcReflectionExecutionPolicy<ReflectionIpcConfig>>;
  try {
    policyConfig = resolveGrpcReflectionExecutionPolicy(config);
  } catch (err) {
    return {
      errorResponse: {
        errorCode: 2,
        errorMessage: `gRPC reflection setup failed: ${sanitizeErrorMessage(err instanceof Error ? err.message : String(err))}`,
      },
    };
  }
  const { url, reflectionService, request, timeout } = policyConfig;

  const version: 'v1' | 'v1alpha' = reflectionService.includes('v1alpha') ? 'v1alpha' : 'v1';

  // Same SSRF resolve+pin (closes the DNS-rebind window) and TLS trust material
  // as the call path, then run reflection over a runtime registry via
  // connect-node — no @grpc/reflection / proto-loader.
  const urlWithScheme = url.includes('://') ? url : `grpc://${url}`;
  const dial = await resolveGrpcDialAddress(urlWithScheme);

  // Reflection carries the request's metadata + auth like any gRPC call (#887).
  // Handle-backed credentials resolve here (after the SSRF pre-flight, as on
  // the call path) via the OS keychain — the plaintext never reaches the
  // renderer — and hop-by-hop / proxy headers are dropped first.
  // A function: each transport attempt (native gRPC, then the Connect fallback)
  // signs its own WSSE UsernameToken (#1098). It runs once here so a setup
  // failure is reported as such.
  let metadata: () => Record<string, string>;
  let interceptors: ReturnType<typeof grpcSigV4Interceptors>;
  try {
    const auth = await materializeExternalProtocolAuth(policyConfig.auth);
    const base = sanitizeRequestHeaders(dropReservedReflectionMetadata(policyConfig.metadata));
    metadata = () => mergeMainSideAuth(base, auth);
    metadata();
    // AWS SigV4 signs each reflection attempt like a call (#1098).
    interceptors = grpcSigV4Interceptors(auth);
  } catch (err) {
    return {
      errorResponse: {
        errorCode: 2,
        errorMessage: `gRPC reflection auth setup failed: ${sanitizeErrorMessage(err instanceof Error ? err.message : String(err))}`,
      },
    };
  }

  try {
    return await executeConnectReflection({
      url: urlWithScheme,
      dial,
      tls: grpcTlsConfig(policyConfig),
      version,
      request: request as Record<string, unknown>,
      metadata,
      ...(interceptors ? { interceptors } : {}),
      timeoutMs: timeout,
    });
  } catch (err) {
    throw new Error(
      err instanceof ConnectError
        ? callFailureText(err.message)
        : sanitizeErrorMessage(err instanceof Error ? err.message : String(err))
    );
  }
}

export function registerGrpcReflectionIPC(): void {
  ipcMain.handle(
    IPC.grpc.reflect,
    createValidatedHandler(IPC.grpc.reflect, ReflectionIpcConfigSchema, sendReflectionRequest)
  );
}
