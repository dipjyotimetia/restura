import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { resolveAuthVariables } from '@shared/auth/resolve-variables';
import { parseGrpcMessageJson } from '@shared/protocol/grpc-json';
import { executeGrpcProxy } from '@shared/protocol/grpc-proxy';
import {
  callKindOf,
  inputFromJson,
  outputToJson,
  registryFromDescriptors,
  registryFromProtoText,
  resolveMethod,
} from '@shared/protocol/grpc-registry';
import {
  grpcMetadataSizeError,
  grpcUnsupportedAuthMessage,
  normalizeBinaryMetadata,
} from '@shared/protocol/grpc-request-policy';
import { GrpcStatusCode, GrpcStatusCodeName } from '@shared/protocol/grpc-status';
import type { GrpcStatusDetail } from '@shared/protocol/grpc-status-details';
import { base64ToBytes, bytesToBase64 } from '@shared/protocol/grpc-web-framing';
import {
  collectGrpcWebEvents,
  executeGrpcWebProxy,
  type GrpcWebEvent,
} from '@shared/protocol/grpc-web-proxy';
import type { Fetcher } from '@shared/protocol/types';
import type { GrpcRequest, GrpcSchemaSnapshot } from '@shared/types';
import { hasVariableToken } from '@shared/variables/tokens';
import type { LoadedRequest } from '../collectionLoader';
import { createUndiciFetcher, guardedUndiciFetcher } from '../undiciFetcher';
import { resolveVarsDeep } from '../varResolver';
import { applyAuthHeaders, oauth2TokenOptions, resolveOAuth2Token } from './auth';
import { materializeExternalSecretsInAuth } from './external-secret-materializer';
import { failureLabel, sharedCoreFailure, thrownOutcome } from './failure';
import {
  executeConnectStream,
  executeGrpcWebServerStream,
  grpcWebFailure,
  type ServerStreamTarget,
} from './grpc-stream';
import type { ExecuteOptions, ExecuteOutcome, GrpcStatusInfo } from './types';
import { preflightRefusal, refusedOutcome } from './variable-guard';

/**
 * gRPC executor. Honours the request's pinned `wireProtocol` (#914):
 *  - absent / `connect` → the shared `executeGrpcProxy` (Connect JSON over
 *    HTTP — schema-less, so the persisted `schema` snapshot is unused; a
 *    server stream goes through `executeConnectServerStream`). Unlike
 *    desktop "auto" there is no native-gRPC attempt; when a server refuses the
 *    Connect protocol (HTTP 404/415, no Connect error body) the failure says so
 *    explicitly instead of passing as a generic UNKNOWN.
 *  - `grpc-web` / `grpc-web-text` → the shared `executeGrpcWebProxy`, encoding
 *    and decoding protobuf with the request's persisted `schema` snapshot
 *    (reflection descriptors or an uploaded `.proto`, #871). No schema →
 *    FAILED_PRECONDITION, nothing sent.
 *  - `grpc` (native HTTP/2) → refused with UNIMPLEMENTED: the CLI has no h2
 *    transport, and silently downgrading to Connect would test a different
 *    protocol than the one pinned.
 * The CLI's `undiciFetcher` is the same one the HTTP path uses.
 *
 * Pre-flight policy shared with the app (`shared/protocol/grpc-request-policy`):
 * auth types gRPC can't apply (SigV4, OAuth 1.0, Digest, NTLM) fail with
 * FAILED_PRECONDITION instead of going out unauthenticated (#900); WSSE is
 * signed per call into the `x-wsse` metadata (#1098). Metadata over 16 KiB
 * fails with INVALID_ARGUMENT (#895).
 *
 * Unary and server-streaming methods run (#1099, see `grpc-stream.ts`): a
 * server stream's messages are collected until the trailers. Client and bidi
 * streaming need a duplex HTTP/2 body the CLI has no transport for, so they
 * fail explicitly rather than silently downgrading to unary.
 */
export async function executeGrpc(
  item: LoadedRequest,
  opts: ExecuteOptions
): Promise<ExecuteOutcome> {
  if (item.type !== 'grpc') {
    return refusedOutcome(`gRPC executor received non-grpc request: ${item.type}`);
  }
  const refused = preflightRefusal(item, opts.vars);
  if (refused) return refused;
  const raw = item.request;
  // Service / method may be templated like the URL (`{{svc}}`), as in the app;
  // every path below builds `/{service}/{method}` from the resolved names.
  const req: GrpcRequest = {
    ...raw,
    service: resolveVarsDeep(raw.service ?? '', opts.vars),
    method: resolveVarsDeep(raw.method ?? '', opts.vars),
  };
  if (req.methodType === 'client-streaming' || req.methodType === 'bidirectional-streaming') {
    return refusedOutcome(clientStreamingRefusal(req.methodType));
  }
  const unsupportedAuth = grpcUnsupportedAuthMessage(req.auth);
  if (unsupportedAuth) {
    return grpcFailure(GrpcStatusCode.FAILED_PRECONDITION, unsupportedAuth);
  }
  if (req.wireProtocol === 'grpc') {
    return grpcFailure(
      GrpcStatusCode.UNIMPLEMENTED,
      'This request is pinned to native gRPC (HTTP/2), which the CLI cannot send yet. ' +
        'Set its wire protocol to Connect or gRPC-Web, or run it from the desktop app.'
    );
  }
  const url = resolveVarsDeep(req.url, opts.vars);
  const unresolved = [req.service, req.method].find((name) => hasVariableToken(name));
  if (unresolved) {
    return grpcFailure(
      GrpcStatusCode.INVALID_ARGUMENT,
      `"${unresolved}" holds a {{variable}} that has no value in this run — define it in the collection or the --env file.`
    );
  }
  const metadata: Record<string, string> = {};
  for (const m of req.metadata ?? []) {
    // Keys are templated too (`{{tenantHeader}}`), as in the app; a key that
    // resolves to empty is skipped like the SSE / WebSocket executors do.
    const key = m.enabled && m.key ? resolveVarsDeep(m.key, opts.vars) : '';
    if (key) metadata[key] = resolveVarsDeep(m.value, opts.vars);
  }
  const message = req.message ? resolveVarsDeep(req.message, opts.vars) : '';
  let parsedMessage: unknown = {};
  if (message.trim().length > 0) {
    try {
      // Same schema-aware placement as the app: int64 fields keep precision as
      // strings, Struct / Value numbers stay numbers. Lazy — compiled only when
      // the message holds an integer beyond 2^53.
      parsedMessage = parseGrpcMessageJson(message, () => {
        try {
          return req.schema ? methodFromSnapshot(req.schema, req).input : undefined;
        } catch {
          return undefined;
        }
      });
    } catch (err) {
      return refusedOutcome(
        `Invalid gRPC message JSON: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const start = Date.now();
  try {
    // Header-based auth (Bearer / Basic / API-key / OAuth2, and WSSE as a fresh
    // per-call UsernameToken, #1098) → gRPC metadata. gRPC has no query channel,
    // so api-key `in: query` is unsupported here.
    const varResolvedAuth = req.auth
      ? resolveAuthVariables(req.auth, (text) => resolveVarsDeep(text, opts.vars))
      : req.auth;
    const externalMaterializedAuth = await materializeExternalSecretsInAuth(
      varResolvedAuth,
      opts.externalSecretResolver
    );
    const resolvedAuth = await resolveOAuth2Token(
      externalMaterializedAuth,
      oauth2TokenOptions(opts)
    );
    applyAuthHeaders(resolvedAuth, metadata, {}, { signWsse: true });
    // `*-bin` values travel base64-encoded (same rule as the app).
    Object.assign(metadata, normalizeBinaryMetadata(metadata));
    const metadataError = grpcMetadataSizeError(metadata);
    if (metadataError) return grpcFailure(GrpcStatusCode.INVALID_ARGUMENT, metadataError);

    const fetcher = opts.dispatcher
      ? createUndiciFetcher(opts.dispatcher)
      : guardedUndiciFetcher(opts.allowLocalhost, opts.allowPrivateIps === true);
    if (req.wireProtocol === 'grpc-web' || req.wireProtocol === 'grpc-web-text') {
      return await executeGrpcWeb(req, url, metadata, parsedMessage, fetcher, opts, start);
    }
    if (req.methodType === 'server-streaming') {
      const target = streamTarget(req, url, metadata, opts);
      return await executeConnectStream(target, parsedMessage, fetcher, opts, start);
    }

    const result = await executeGrpcProxy(
      {
        url,
        service: req.service,
        method: req.method,
        metadata,
        message: parsedMessage,
        // Per-request timeout (saved with the request, #921) overrides the
        // global --timeout — same precedence as the HTTP executor.
        timeout: req.timeout && req.timeout > 0 ? req.timeout : opts.timeoutMs,
      },
      fetcher,
      {
        allowLocalhost: opts.allowLocalhost,
        allowPrivateIPs: opts.allowPrivateIps === true,
        ...(opts.signal ? { signal: opts.signal } : {}),
      }
    );
    const durationMs = Date.now() - start;

    if (result.ok) {
      const grpcCode = result.response.grpcStatus;
      const passed = grpcCode === 0; // gRPC OK
      return {
        status: passed ? 200 : 500,
        passed,
        durationMs,
        bodyBytes: result.response.size,
        responseHeaders: result.response.headers,
        responseTrailers: result.response.trailers,
        responseBody:
          typeof result.response.data === 'string'
            ? result.response.data
            : JSON.stringify(result.response.data),
        grpcStatus: statusInfo(grpcCode, result.response.grpcStatusText, result.response),
        ...(passed
          ? {}
          : {
              errorMessage: connectFailureMessage(
                result.response.grpcStatusText,
                result.response.data,
                req.wireProtocol
              ),
            }),
      };
    }
    const payload = result.payload;
    // `ok: false` is the shared core's own verdict, never a server answer
    // (a Connect error the server sent comes back `ok: true`).
    const failure = sharedCoreFailure(result.status);
    if ('error' in payload) {
      return {
        status: result.status,
        passed: false,
        durationMs,
        bodyBytes: 0,
        errorMessage: failureLabel(payload.error, Boolean(opts.proxy)),
        ...failure,
      };
    }
    return {
      status: result.status,
      passed: false,
      durationMs,
      bodyBytes: payload.size,
      responseHeaders: payload.headers,
      responseTrailers: payload.trailers,
      grpcStatus: statusInfo(payload.grpcStatus, payload.grpcStatusText, payload),
      errorMessage: connectFailureMessage(payload.grpcStatusText, payload.data, req.wireProtocol),
      ...failure,
    };
  } catch (err) {
    return thrownOutcome(err, Date.now() - start);
  }
}

/**
 * `gRPC <STATUS>: <reason>` for a failed Connect call. A refusal of the
 * Connect protocol itself (HTTP 404/415 with no Connect error body) on an
 * *auto* request names the parity gap: the desktop app would have dialled
 * native gRPC, which the CLI cannot.
 */
function connectFailureMessage(
  statusText: string,
  data: unknown,
  wireProtocol: GrpcRequest['wireProtocol']
): string {
  const reason =
    data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
      ? (data as { error: string }).error
      : '';
  // A refusal of Connect itself (404/415 without a Connect error body), or an
  // HTTP/2-only (h2c prior-knowledge) server answering our HTTP/1.1 request
  // with an HTTP/2 preface — the usual plaintext grpc-go / grpc-js setup.
  const refusedConnect =
    /^HTTP (404|415)\b/.test(reason) ||
    /does not match the HTTP\/1\.1 protocol|HPE_INVALID_CONSTANT/.test(reason);
  const note =
    refusedConnect && !wireProtocol
      ? ' The CLI sends "auto" requests over the Connect protocol only; this server looks native-gRPC-only (desktop "auto" would dial native gRPC). Pin the request to gRPC-Web if the server supports it, or run it from the desktop app.'
      : '';
  return `gRPC ${statusText}${reason ? `: ${reason}` : ''}${note}`;
}

/** Client and bidi streaming: refused, with what the CLI does run. */
function clientStreamingRefusal(kind: string): string {
  return (
    `The CLI does not support ${kind} gRPC methods: client and bidi streaming need an HTTP/2 transport the CLI does not have. ` +
    'Unary and server-streaming methods run; run this one from the desktop app.'
  );
}

/** The `grpcStatus` of an outcome, with the error's decoded details when sent (#1100). */
function statusInfo(
  code: number,
  message: string,
  response: { statusDetails?: GrpcStatusDetail[] }
): GrpcStatusInfo {
  return {
    code,
    message,
    ...(response.statusDetails?.length ? { details: response.statusDetails } : {}),
  };
}

function streamTarget(
  req: GrpcRequest,
  url: string,
  metadata: Record<string, string>,
  opts: ExecuteOptions
): ServerStreamTarget {
  return {
    url,
    service: req.service,
    method: req.method,
    metadata,
    timeout: req.timeout && req.timeout > 0 ? req.timeout : opts.timeoutMs,
  };
}

function grpcFailure(code: GrpcStatusCode, message: string, durationMs = 0): ExecuteOutcome {
  const name = GrpcStatusCodeName[code] ?? 'UNKNOWN';
  return {
    status: 0,
    passed: false,
    durationMs,
    bodyBytes: 0,
    grpcStatus: { code, message: name },
    errorMessage: `gRPC ${name}: ${message}`,
  };
}

const NO_SCHEMA =
  'gRPC-Web needs the service schema — save the request with a reflection snapshot or an uploaded .proto.';

/** Build a registry from the persisted schema snapshot and resolve the method. */
function methodFromSnapshot(snapshot: GrpcSchemaSnapshot | undefined, req: GrpcRequest) {
  if (!snapshot) throw new Error(NO_SCHEMA);
  const registry =
    snapshot.kind === 'descriptors'
      ? registryFromDescriptors(snapshot.descriptors)
      : registryFromProtoText(snapshot.text, snapshot.fileName);
  return resolveMethod(registry, req.service, req.method).method;
}

/**
 * One gRPC-Web call (unary here; server streaming in `grpc-stream.ts`) through the shared orchestrator (framing, SSRF,
 * header policy, deadline, size cap, status resolution). Schema-side work —
 * JSON ⇄ protobuf — uses the request's persisted snapshot, as the web app's
 * `makeGrpcWebRequest` does. Unknown request keys are rejected (the shared
 * strict default): CI should fail on a typo rather than send defaults.
 */
async function executeGrpcWeb(
  req: GrpcRequest,
  url: string,
  metadata: Record<string, string>,
  message: unknown,
  fetcher: Fetcher,
  opts: ExecuteOptions,
  start: number
): Promise<ExecuteOutcome> {
  let method: ReturnType<typeof methodFromSnapshot>;
  try {
    method = methodFromSnapshot(req.schema, req);
  } catch (err) {
    return grpcFailure(
      GrpcStatusCode.FAILED_PRECONDITION,
      err instanceof Error ? err.message : String(err)
    );
  }
  const kind = callKindOf(method);
  if (kind === 'client-streaming' || kind === 'bidirectional-streaming') {
    return grpcFailure(GrpcStatusCode.UNIMPLEMENTED, clientStreamingRefusal(kind));
  }
  let encoded: string;
  try {
    const input = inputFromJson(method, message) as Parameters<typeof toBinary>[1];
    encoded = bytesToBase64(toBinary(method.input, input));
  } catch (err) {
    return grpcFailure(
      GrpcStatusCode.INVALID_ARGUMENT,
      err instanceof Error ? err.message : String(err)
    );
  }

  const target = streamTarget(req, url, metadata, opts);
  const format = req.wireProtocol === 'grpc-web-text' ? 'text' : 'binary';
  if (kind === 'server-streaming') {
    return executeGrpcWebServerStream(target, method, encoded, format, fetcher, opts, start);
  }
  const result = executeGrpcWebProxy({ ...target, message: encoded, format }, fetcher, {
    allowLocalhost: opts.allowLocalhost,
    allowPrivateIPs: opts.allowPrivateIps === true,
  });
  if (!result.ok) {
    return {
      status: result.status,
      passed: false,
      durationMs: Date.now() - start,
      bodyBytes: 0,
      errorMessage: failureLabel(result.payload.error, Boolean(opts.proxy)),
      ...sharedCoreFailure(result.status),
    };
  }
  const onAbort = () => result.cancel();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  let collected: Awaited<ReturnType<typeof collectGrpcWebEvents>>;
  // A `headers` event means the server answered over HTTP; without one, an
  // UNAVAILABLE / DEADLINE_EXCEEDED end is the core's own transport verdict.
  let answered = false;
  async function* tapAnswered(events: AsyncIterable<GrpcWebEvent>) {
    for await (const event of events) {
      if (event.type === 'headers') answered = true;
      yield event;
    }
  }
  try {
    collected = await collectGrpcWebEvents(tapAnswered(result.events));
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
  }
  const durationMs = Date.now() - start;
  let { end } = collected;
  let body: unknown;
  if (end.grpcStatus === GrpcStatusCode.OK) {
    try {
      const first = collected.messages[0];
      body =
        first === undefined
          ? {}
          : outputToJson(method, fromBinary(method.output, base64ToBytes(first)));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      end = {
        ...end,
        grpcStatus: GrpcStatusCode.INTERNAL,
        grpcStatusText: GrpcStatusCodeName[GrpcStatusCode.INTERNAL] ?? 'INTERNAL',
        grpcMessage: `Failed to decode gRPC-Web response message: ${reason}`,
      };
    }
  }
  const passed = end.grpcStatus === GrpcStatusCode.OK;
  return {
    ...grpcWebFailure(end, answered),
    status: passed ? 200 : 500,
    passed,
    durationMs,
    bodyBytes: end.size,
    responseHeaders: collected.headers,
    responseTrailers: end.trailers,
    responseBody: JSON.stringify(passed ? body : { error: end.grpcMessage ?? end.grpcStatusText }),
    grpcStatus: statusInfo(end.grpcStatus, end.grpcStatusText, end),
    ...(passed
      ? {}
      : {
          errorMessage: `gRPC ${end.grpcStatusText}${end.grpcMessage ? `: ${failureLabel(end.grpcMessage, Boolean(opts.proxy))}` : ''}`,
        }),
  };
}
