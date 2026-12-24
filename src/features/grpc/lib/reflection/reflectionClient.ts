import { isReflectionUnavailable as isSharedReflectionUnavailable } from '@shared/protocol/grpc-reflection-fallback';
import { linkReflectedDescriptors } from '@shared/protocol/grpc-registry';
import type { GrpcWsseCredential } from '@shared/protocol/grpc-schema';
import { ipcErrorMessage } from '@/lib/shared/ipcErrorMessage';
import { isElectron, workerAuthHeaders, workerBaseUrl } from '@/lib/shared/platform';
import type { AuthConfig, GrpcRequest, ReflectionResult, ReflectionServiceInfo } from '@/types';
import { GrpcStatusCode } from '@/types';
import { grpcMainSideAuth, withWsse } from '../grpcAuth';
import { GrpcClientError, prepareGrpcRequest, relayErrorStatus } from '../grpcClient';
import { type GrpcTlsOptions, resolveGrpcTls } from '../grpcTls';
import {
  cacheMessageTypes,
  createSchemaScope,
  parseFileDescriptor,
  type SchemaScope,
} from './protoParser';
import { buildServiceInfo } from './serviceDiscovery';
import {
  type RawReflectionResponse,
  REFLECTION_SERVICE_V1,
  REFLECTION_SERVICE_V1_ALPHA,
} from './types';

/**
 * Metadata + auth a reflection query carries (#887) — the same the request
 * would send, so reflection works behind an auth gateway.
 */
export interface ReflectionCredentials {
  /** Resolved metadata, incl. inline auth headers (lowercase keys). */
  metadata: Record<string, string>;
  /**
   * Present when the auth carries a SecretRef handle the renderer can't read,
   * or is WSSE: desktop applies it main-side per reflection call; web rejects a
   * handle (handles are desktop-only).
   */
  auth?: AuthConfig;
  /** Inline WSSE credentials: the web relay builds a fresh x-wsse header per call (#1098). */
  wsse?: GrpcWsseCredential;
}

/**
 * Build reflection credentials from the request being edited: enabled
 * metadata with `{{vars}}` resolved plus inline auth headers — the exact
 * metadata a call would send — via the call path's own `prepareGrpcRequest`
 * (header-size policy included). The message body is irrelevant to
 * reflection, so an unfinished/invalid message is ignored.
 */
export function reflectionCredentialsFor(
  request: GrpcRequest,
  resolveVariables: (text: string) => string
): ReflectionCredentials {
  const { metadata } = prepareGrpcRequest({ ...request, message: '' }, resolveVariables);
  return {
    metadata,
    ...(grpcMainSideAuth(request.auth) ? { auth: request.auth } : {}),
    ...withWsse(request.auth),
  };
}

/** v1 reflection is missing on the server (UNIMPLEMENTED / NOT_FOUND), as opposed to failing. */
function isReflectionUnavailable(error: unknown): boolean {
  return isSharedReflectionUnavailable(
    error,
    error instanceof GrpcClientError ? error.statusCode : undefined
  );
}

export class GrpcReflectionClient {
  private baseUrl: string;
  private reflectionVersion: 'v1' | 'v1alpha' = 'v1';
  private timeout: number;
  private credentials: ReflectionCredentials | undefined;
  // Resolved once — baseUrl is fixed for the client's lifetime, so every
  // reflection round-trip (listServices + each fileContainingSymbol/byFilename)
  // shares the same per-host TLS material instead of re-scanning the cert lists.
  private tls: GrpcTlsOptions | undefined;

  constructor(baseUrl: string, timeout = 30000, credentials?: ReflectionCredentials) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeout = timeout;
    this.credentials = credentials;
    this.tls = resolveGrpcTls(this.baseUrl);
  }

  async discoverServices(): Promise<ReflectionResult> {
    try {
      let services: string[];
      try {
        services = await this.listServices(REFLECTION_SERVICE_V1);
        this.reflectionVersion = 'v1';
      } catch (v1Error) {
        // Only an absent v1 service justifies trying v1alpha; auth, network or
        // deadline failures would just repeat, and the v1 error is the real one.
        if (!isReflectionUnavailable(v1Error)) throw v1Error;
        services = await this.listServices(REFLECTION_SERVICE_V1_ALPHA);
        this.reflectionVersion = 'v1alpha';
      }

      const userServices = services.filter((s) => !s.startsWith('grpc.reflection.'));
      const serviceInfos: ReflectionServiceInfo[] = [];
      let firstFailure: unknown;

      for (const serviceName of userServices) {
        try {
          serviceInfos.push(await this.getServiceInfo(serviceName));
        } catch (error) {
          firstFailure ??= error;
          console.warn(`Failed to get info for service ${serviceName}:`, error);
        }
      }

      if (userServices.length > 0 && serviceInfos.length === 0) {
        throw new GrpcClientError(
          `Reflection listed ${userServices.length} service(s) but could not load any of them: ${
            firstFailure instanceof Error ? firstFailure.message : String(firstFailure)
          }`,
          firstFailure instanceof GrpcClientError ? firstFailure.statusCode : GrpcStatusCode.UNKNOWN
        );
      }

      return {
        success: true,
        services: serviceInfos,
        serverUrl: this.baseUrl,
        timestamp: Date.now(),
      };
    } catch (error) {
      return {
        success: false,
        services: [],
        error: error instanceof Error ? error.message : 'Failed to discover services',
        serverUrl: this.baseUrl,
        timestamp: Date.now(),
      };
    }
  }

  private async listServices(reflectionServiceName: string): Promise<string[]> {
    const response = await this.sendReflectionRequest(reflectionServiceName, { listServices: '' });

    if (response.errorResponse) {
      throw new GrpcClientError(
        response.errorResponse.errorMessage,
        response.errorResponse.errorCode as GrpcStatusCode
      );
    }
    if (!response.listServicesResponse) {
      throw new GrpcClientError(
        'Invalid reflection response: missing listServicesResponse',
        GrpcStatusCode.INTERNAL
      );
    }

    return response.listServicesResponse.service.map((s) => s.name);
  }

  private async getServiceInfo(serviceName: string): Promise<ReflectionServiceInfo> {
    const reflectionServiceName =
      this.reflectionVersion === 'v1' ? REFLECTION_SERVICE_V1 : REFLECTION_SERVICE_V1_ALPHA;

    const response = await this.sendReflectionRequest(reflectionServiceName, {
      fileContainingSymbol: serviceName,
    });

    if (response.errorResponse) {
      throw new GrpcClientError(
        response.errorResponse.errorMessage,
        response.errorResponse.errorCode as GrpcStatusCode
      );
    }
    if (!response.fileDescriptorResponse) {
      throw new GrpcClientError(
        'Invalid reflection response: missing fileDescriptorResponse',
        GrpcStatusCode.INTERNAL
      );
    }

    // Retain the raw base64 descriptors (and resolve transitive imports) so every
    // consumer — the Electron proto-loader, web Connect/gRPC-Web registries and
    // the saved snapshot the CLI replays — gets the complete FileDescriptorSet,
    // losslessly. Parsing also populates the schema caches the request-template
    // UI reads.
    const { descriptors, parsed, scope } = await this.fetchDescriptorClosure(
      response.fileDescriptorResponse.fileDescriptorProto,
      reflectionServiceName
    );

    for (const fd of parsed) {
      if (fd.service) {
        for (const svc of fd.service) {
          const fullName = fd.package ? `${fd.package}.${svc.name}` : svc.name || '';
          if (fullName === serviceName || svc.name === serviceName) {
            const info = buildServiceInfo(svc, fd.package || '', scope);
            if (descriptors.length > 0) info.descriptors = descriptors;
            return info;
          }
        }
      }
    }

    throw new GrpcClientError(
      `Service ${serviceName} not found in file descriptors`,
      GrpcStatusCode.NOT_FOUND
    );
  }

  /**
   * Parse the symbol's file descriptors, then walk `dependency[]` via
   * `fileByFilename` until the import graph is closed, link and cache them, so the resulting
   * FileDescriptorSet has every type its consumers need — on every platform:
   * web builds registries from these descriptors too (`registryFromDescriptors`
   * throws on a missing non-WKT import). Most spec-compliant servers already
   * bundle transitive deps in the first response, so the loop is usually a no-op.
   */
  private async fetchDescriptorClosure(
    initialEncoded: string[],
    reflectionServiceName: string
  ): Promise<{
    descriptors: string[];
    parsed: ReturnType<typeof parseFileDescriptor>[];
    scope: SchemaScope;
  }> {
    const scope = createSchemaScope();
    const rawByName = new Map<string, string>();
    const have = new Set<string>();
    const needed = new Set<string>();

    const ingest = (encoded: string): void => {
      const descriptor = parseFileDescriptor(encoded);
      const name = descriptor.name || `anon-${rawByName.size}`;
      rawByName.set(name, encoded);
      have.add(name);
      for (const dep of descriptor.dependency ?? []) {
        if (!have.has(dep)) needed.add(dep);
      }
    };

    initialEncoded.forEach(ingest);

    let guard = 0;
    while (needed.size > 0 && guard++ < 500) {
      const filename = needed.values().next().value as string;
      needed.delete(filename);
      if (have.has(filename)) continue;
      try {
        const depResponse = await this.sendReflectionRequest(reflectionServiceName, {
          fileByFilename: filename,
        });
        if (depResponse.fileDescriptorResponse) {
          depResponse.fileDescriptorResponse.fileDescriptorProto.forEach(ingest);
        }
      } catch {
        // Best-effort: a missing dep may still be a bundled well-known type
        // (protobufjs / the registry back-fill). Mark resolved so the loop ends.
      }
      have.add(filename);
    }

    const descriptors = linkReflectedDescriptors(Array.from(rawByName.values()));
    const parsed = descriptors.map(parseFileDescriptor);
    for (const fd of parsed) cacheMessageTypes(fd, scope);
    return { descriptors, parsed, scope };
  }

  private async sendReflectionRequest(
    reflectionServiceName: string,
    request: unknown
  ): Promise<RawReflectionResponse> {
    if (!isElectron()) {
      return this.sendReflectionRequestViaProxy(request);
    }

    // Electron: use native binary gRPC via main-process IPC. Reflection dials
    // the same TLS endpoint as the call, so it needs the same trust material
    // (else Discover silently fails on a self-signed / private-CA server).
    // `this.tls` already omits absent keys, so spread it whole.
    try {
      const response = await window.electron!.grpc.reflect({
        url: this.baseUrl,
        reflectionService: reflectionServiceName,
        request: request as Record<string, unknown>,
        timeout: this.timeout,
        // Request metadata + any handle-backed auth descriptor (resolved in main).
        ...(this.credentials?.metadata && { metadata: this.credentials.metadata }),
        ...(this.credentials?.auth && { auth: this.credentials.auth }),
        ...(this.tls ?? {}),
      });
      return response as RawReflectionResponse;
    } catch (error) {
      if (error instanceof GrpcClientError) throw error;
      throw new GrpcClientError(
        ipcErrorMessage(error, 'Unknown error'),
        GrpcStatusCode.UNAVAILABLE
      );
    }
  }

  private async sendReflectionRequestViaProxy(request: unknown): Promise<RawReflectionResponse> {
    // Handle-backed secrets resolve only in the desktop main process; fail
    // fast instead of reflecting unauthenticated (mirrors makeProxyGrpcRequest).
    // Inline WSSE travels as `wsse` (the relay signs it); any other `auth` is a handle.
    if (this.credentials?.auth && !this.credentials.wsse) {
      throw new GrpcClientError(
        'This credential uses a stored secret handle, which is only available in the Restura desktop app. ' +
          'Switch the credential to an inline value to reflect on the web.',
        GrpcStatusCode.UNAUTHENTICATED
      );
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await fetch(`${workerBaseUrl()}/api/grpc/reflection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...workerAuthHeaders() },
        body: JSON.stringify({
          url: this.baseUrl,
          request,
          timeout: this.timeout,
          ...(this.credentials?.metadata && { metadata: this.credentials.metadata }),
          ...(this.credentials?.wsse && { wsse: this.credentials.wsse }),
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorData = (await response.json().catch(() => ({}))) as { error?: string };
        throw new GrpcClientError(
          errorData.error || `Reflection request failed: ${response.statusText}`,
          relayErrorStatus(response.status)
        );
      }

      const responseData = (await response.json()) as RawReflectionResponse & { error?: string };

      if (responseData.error) {
        throw new GrpcClientError(responseData.error, GrpcStatusCode.INTERNAL);
      }

      return responseData;
    } catch (error) {
      clearTimeout(timeoutId);
      if (error instanceof GrpcClientError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        throw new GrpcClientError('Reflection request timed out', GrpcStatusCode.DEADLINE_EXCEEDED);
      }
      throw new GrpcClientError(
        `Failed to connect to reflection service: ${error instanceof Error ? error.message : 'Unknown error'}`,
        GrpcStatusCode.UNAVAILABLE
      );
    }
  }
}
