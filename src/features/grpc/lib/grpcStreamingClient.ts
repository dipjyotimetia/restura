/**
 * gRPC streaming client.
 *
 * Two transports behind one `GrpcStreamingHandle`:
 *  - Web: `@connectrpc/connect-web` driven by a runtime descriptor registry
 *    (built from reflection descriptors or uploaded `.proto` text — see
 *    `shared/protocol/grpc-registry`). Browser fetch can't duplex a request
 *    body, so only `server-streaming` runs here; client/bidi are desktop-only.
 *  - Electron: the IPC bridge → connect-node in the main process, which handles
 *    all four call types (see `startElectronInteractiveStream`).
 *
 * Both expose the same async-iterator handle so the UI is transport-agnostic.
 */

import type { DescMethod, DescService, Registry } from '@bufbuild/protobuf';
import { ConnectError, createClient, type Transport } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { resolveAuthVariables } from '@shared/auth/resolve-variables';
import {
  callKindOf,
  inputFromJson,
  outputToJson,
  registryFromDescriptors,
  registryFromProtoText,
  resolveMethod,
} from '@shared/protocol/grpc-registry';
import { normalizeBinaryMetadata } from '@shared/protocol/grpc-request-policy';
import { toGrpcStatusCode } from '@shared/protocol/grpc-status';
import { connectErrorDetails, type GrpcStatusDetail } from '@shared/protocol/grpc-status-details';
import { grpcBaseUrl } from '@shared/protocol/grpc-url';
import { flattenHeaders } from '@shared/protocol/header-utils';
import { withEffectiveAuth } from '@/features/auth/lib/authInheritance';
import { resolveInheritedAuthForSend } from '@/features/auth/lib/resolveInheritedAuthFor';
import { checkBrowserSocketTargetFromSettings } from '@/lib/shared/browserSocketPolicy';
import { getElectronAPI, isElectron } from '@/lib/shared/platform';
import type { GrpcRequest } from '@/types';
import { GrpcStatusCode, GrpcStatusCodeName } from '@/types';
import { EVENT_PREFIX, eventChannel } from '../../../../electron/shared/channels';
import {
  buildAuthMetadata,
  desktopWireProtocol,
  GrpcClientError,
  grpcAuthNeedsMainSideApply,
  prepareGrpcRequest,
  webWireProtocolError,
} from './grpcClient';
import { resolveGrpcTls } from './grpcTls';
import { validateGrpcUrl, validateMethodName, validateServiceName } from './grpcValidation';
import {
  decodeGrpcWebMessage,
  grpcWebStatusDetails,
  isGrpcWebWire,
  prepareGrpcWebCall,
  streamGrpcWebViaWorker,
} from './grpcWebClient';
import { grpcUnknownFieldsMode, resolveInputMessage, withoutUnknownFields } from './unknownFields';

export interface GrpcStreamFinal {
  headers: Record<string, string>;
  trailers: Record<string, string>;
  status: GrpcStatusCode;
  statusMessage?: string;
  /** Decoded google.rpc.Status details when the stream ended in an error (#883). */
  statusDetails?: GrpcStatusDetail[];
}

export interface GrpcStreamingHandle<TIn = unknown, TOut = unknown> {
  /** Async iterable of inbound messages from the server. */
  messages: AsyncIterable<TOut>;
  /** Send an outbound message. Throws for server-streaming methods. */
  send(message: TIn): Promise<void>;
  /** Signal end of outbound stream. No-op for server-streaming. */
  closeSend(): void;
  /** Cancel the entire RPC. */
  cancel(): void;
  /** Resolves when the stream ends with the final headers, trailers, and gRPC status. */
  done: Promise<GrpcStreamFinal>;
}

export interface StartGrpcStreamArgs {
  request: GrpcRequest;
  resolveVariables: (text: string) => string;
  /** Inject a ConnectRPC transport for tests (e.g. createRouterTransport). */
  transport?: Transport;
  /** Connection timeout in ms. */
  timeoutMs?: number;
  /** Proto file content (uploaded `.proto`). Use this OR `descriptors`. */
  protoContent?: string;
  /** Proto file name — paired with `protoContent`. */
  protoFileName?: string;
  /**
   * Base64 binary FileDescriptorProtos from reflection (preferred over
   * `protoContent` — lossless). Built into a runtime registry via bufbuild.
   */
  descriptors?: string[];
  /** Enable gzip compression on the Electron IPC streaming call. */
  useCompression?: boolean;
}

const DEFAULT_TIMEOUT = 30_000;
/**
 * Start a gRPC stream against the request's method. Electron handles all four
 * call types via IPC; the web path supports `server-streaming` only (browser
 * fetch can't duplex), so client/bidi throw a desktop-only error there.
 */
export async function startGrpcStream<TIn = unknown, TOut = unknown>(
  rawArgs: StartGrpcStreamArgs
): Promise<GrpcStreamingHandle<TIn, TOut>> {
  // Folder/collection auth inheritance, matching unary sends (the registry
  // runner applies `withEffectiveAuth` before `prepareGrpcRequest`). Without
  // this an inherited unsupported type (e.g. SigV4) slipped past the #900
  // block and inherited Bearer/Basic was silently dropped from streams.
  // Refuses a Postman-guard-blocked request (#1232).
  const inherited = resolveInheritedAuthForSend(rawArgs.request);
  const authed = inherited ? withEffectiveAuth(rawArgs.request, inherited.auth) : rawArgs.request;
  // Every transport below builds `/{service}/{method}` from these fields, so a
  // templated `{{service}}` is resolved once here, as are auth fields (the URL
  // is resolved by prepareGrpcRequest / the IPC path).
  const args: StartGrpcStreamArgs = {
    ...rawArgs,
    request: {
      ...authed,
      service: rawArgs.resolveVariables(authed.service),
      method: rawArgs.resolveVariables(authed.method),
      auth: resolveAuthVariables(authed.auth, rawArgs.resolveVariables),
    },
  };
  // Basic validation of what will actually be dialled — `{{variables}}`
  // resolved first, so a templated URL/service/method is checked by value.
  const strict = { allowTemplates: false } as const;
  const urlCheck = validateGrpcUrl(args.resolveVariables(args.request.url), strict);
  if (!urlCheck.valid) {
    throw new Error(urlCheck.error ?? 'Invalid gRPC URL');
  }
  const serviceCheck = validateServiceName(args.request.service, strict);
  if (!serviceCheck.valid) {
    throw new Error(serviceCheck.error ?? 'Invalid service name');
  }
  const methodCheck = validateMethodName(args.request.method, strict);
  if (!methodCheck.valid) {
    throw new Error(methodCheck.error ?? 'Invalid method name');
  }

  const isStreamingType =
    args.request.methodType === 'server-streaming' ||
    args.request.methodType === 'client-streaming' ||
    args.request.methodType === 'bidirectional-streaming';
  if (!isStreamingType) {
    throw new Error(
      `startGrpcStream only supports streaming method types; got '${args.request.methodType}'.`
    );
  }

  // Electron: every streaming type goes through the IPC → connect-node transport
  // (real HTTP/2 gRPC, works against any gRPC server, resolves secret handles
  // main-side). The connect-web path below is the web-only fallback and only
  // speaks the Connect/gRPC-Web protocol.
  if (isElectron()) {
    return startElectronInteractiveStream<TIn, TOut>(args) as GrpcStreamingHandle<TIn, TOut>;
  }

  // Web (no IPC). Client/bidi need a request duplex the browser fetch can't
  // provide, so they are desktop-only.
  if (
    args.request.methodType === 'client-streaming' ||
    args.request.methodType === 'bidirectional-streaming'
  ) {
    throw new Error(
      `${args.request.methodType} is currently available in the desktop app only. ` +
        `Use the Electron desktop app to send and receive client or bidirectional streams.`
    );
  }

  const wireError = webWireProtocolError(args.request.wireProtocol);
  if (wireError) throw new Error(wireError.message);

  // gRPC-Web (#914): relayed through the Worker, which streams each message
  // back as it arrives — reaches Envoy grpc_web / grpcwebproxy endpoints that
  // the browser-direct Connect transport below cannot.
  if (isGrpcWebWire(args.request.wireProtocol)) {
    return startGrpcWebServerStream<TIn, TOut>(args);
  }

  // Resolve variables; prepareGrpcRequest also parses the message JSON. It
  // throws GrpcClientError("Invalid JSON message") on bad JSON — re-surface as
  // a plain Error with the substring expected by callers.
  let prepared: ReturnType<typeof prepareGrpcRequest>;
  try {
    prepared = prepareGrpcRequest(args.request, args.resolveVariables, {
      descriptors: args.descriptors,
      protoContent: args.protoContent,
      protoFileName: args.protoFileName,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to prepare request';
    if (/json/i.test(msg)) {
      throw new Error(`Invalid JSON in request message: ${msg}`);
    }
    throw err;
  }

  // The web path is a direct connection to the upstream, so a stored secret
  // handle can't be resolved at the wire (the Electron IPC path resolves it
  // main-side). Reject clearly instead of sending an unauthenticated stream.
  if (grpcAuthNeedsMainSideApply(args.request.auth)) {
    throw new Error(
      'This credential uses a stored secret handle. Server-streaming uses a direct ' +
        'connection that cannot read it — switch the credential to an inline value.'
    );
  }

  // Build a runtime registry from reflection descriptors (preferred — lossless)
  // or uploaded `.proto` text. ConnectRPC needs the schema to (de)serialise,
  // unlike the old hand-rolled JSON relay.
  const registry = args.descriptors?.length
    ? registryFromDescriptors(args.descriptors)
    : args.protoContent
      ? registryFromProtoText(args.protoContent)
      : null;
  if (!registry) {
    throw new Error(
      'Server-streaming needs a schema — upload a .proto or use server reflection first.'
    );
  }
  const { service, method } = resolveMethod(registry, args.request.service, args.request.method);
  if (callKindOf(method) !== 'server-streaming') {
    throw new Error(`Method "${args.request.method}" is not a server-streaming method.`);
  }

  // The browser connects to the upstream directly — the Worker's SSRF guard
  // never sees it — so apply the same target policy as every other
  // browser-direct socket (#898) before opening.
  assertBrowserGrpcStreamTarget(prepared.url);

  // Connect appends `/<service>/<method>` to baseUrl, so a query/fragment in
  // the request URL must go (as the Worker/IPC call paths drop it).
  const baseUrl = grpcBaseUrl(prepared.url);
  // Connect JSON needs the schema's registry to (de)serialise
  // google.protobuf.Any payloads (`@type`), on the request and the replies.
  const transport =
    args.transport ??
    createConnectTransport({ baseUrl, useBinaryFormat: false, jsonOptions: { registry } });

  return startConnectServerStream<TIn, TOut>({
    transport,
    registry,
    service,
    method,
    input: inputFromJson(method, prepared.message, {
      ignoreUnknownFields: grpcUnknownFieldsMode() !== 'block',
    }),
    // `-bin` normalisation covers the auth headers too (as prepareGrpcRequest does).
    headers: normalizeBinaryMetadata({
      ...prepared.metadata,
      ...buildAuthMetadata(args.request.auth),
    }),
    timeoutMs: args.timeoutMs ?? DEFAULT_TIMEOUT,
  });
}

function isDevBuild(): boolean {
  try {
    return import.meta.env?.DEV === true;
  } catch {
    return false;
  }
}

/**
 * Web Connect server-streaming is a direct browser connection: refuse
 * loopback / private / cloud-metadata targets per the user's Security
 * settings (shared browser-socket policy), and explain up front that a
 * production web build's CSP (`connect-src 'self' https: …`) blocks
 * cleartext `http://` instead of failing with an opaque network error.
 */
export function assertBrowserGrpcStreamTarget(url: string): void {
  if (isElectron()) return;
  if (/^http:\/\//i.test(url) && !isDevBuild()) {
    throw new Error(
      'Server-streaming in the browser connects to the server directly, and the web app may only open https:// connections. ' +
        'Use an https:// endpoint, switch the wire protocol to gRPC-Web (relayed by the Restura server), or use the desktop app.'
    );
  }
  const target = checkBrowserSocketTargetFromSettings(url);
  if (!target.ok) throw new Error(`Connection refused: ${target.error}`);
}

interface ConnectServerStreamArgs {
  transport: Transport;
  /** The call's schema — also decodes non-google.rpc error detail types. */
  registry: Registry;
  service: DescService;
  method: DescMethod;
  /** The request message, already parsed into a schema message via inputFromJson. */
  input: unknown;
  headers: Record<string, string>;
  /** 0 = no deadline. */
  timeoutMs: number;
}

/**
 * Drive a server-streaming RPC through a ConnectRPC client. Mirrors the Electron
 * handle's contract: inbound messages flow through the async iterator; a gRPC
 * error surfaces as an iterator throw; `done` ALWAYS resolves (never rejects)
 * carrying the final status + headers + trailers, so a caller that doesn't await
 * it after the iterator throws can't trigger an unhandled rejection.
 */
function startConnectServerStream<TIn, TOut>(
  args: ConnectServerStreamArgs
): GrpcStreamingHandle<TIn, TOut> {
  const controller = new AbortController();

  let resolveDone!: (v: GrpcStreamFinal) => void;
  const done = new Promise<GrpcStreamFinal>((res) => {
    resolveDone = res;
  });

  let header: Headers | undefined;
  let trailer: Headers | undefined;
  let consumed = false;

  async function* iterate(): AsyncIterable<TOut> {
    if (consumed) throw new Error('Stream messages can only be iterated once');
    consumed = true;

    const client = createClient(args.service, args.transport) as Record<
      string,
      (input: unknown, options: unknown) => AsyncIterable<unknown>
    >;
    const invoke = client[args.method.localName];
    if (typeof invoke !== 'function') {
      throw new Error(`gRPC client has no method "${args.method.localName}"`);
    }

    try {
      const stream = invoke(args.input, {
        headers: args.headers,
        signal: controller.signal,
        // connect-es treats timeoutMs <= 0 as an already-expired deadline;
        // "no deadline" (0) means omit it.
        timeoutMs: args.timeoutMs > 0 ? args.timeoutMs : undefined,
        onHeader: (h: Headers) => {
          header = h;
        },
        onTrailer: (t: Headers) => {
          trailer = t;
        },
      });
      for await (const msg of stream) {
        yield outputToJson(args.method, msg) as TOut;
      }
      resolveDone({
        headers: flattenHeaders(header),
        trailers: flattenHeaders(trailer),
        status: GrpcStatusCode.OK,
      });
    } catch (err) {
      if (controller.signal.aborted) {
        resolveDone({
          headers: flattenHeaders(header),
          trailers: flattenHeaders(trailer),
          status: GrpcStatusCode.CANCELLED,
          statusMessage: 'Stream cancelled',
        });
        return; // cancellation is not surfaced as an iterator error
      }
      // Connect's Code enum is numerically identical to the gRPC status codes.
      const ce = ConnectError.from(err);
      const statusDetails = connectErrorDetails(ce, args.registry);
      resolveDone({
        headers: flattenHeaders(header),
        trailers: flattenHeaders(trailer ?? ce.metadata),
        status: toGrpcStatusCode(ce.code),
        statusMessage: ce.rawMessage,
        ...(statusDetails ? { statusDetails } : {}),
      });
      throw new Error(ce.rawMessage);
    }
  }

  return {
    messages: iterate(),
    async send() {
      throw new Error('send() is not supported for server-streaming methods');
    },
    closeSend() {
      // no-op for server-streaming
    },
    cancel() {
      controller.abort();
      resolveDone({
        headers: {},
        trailers: {},
        status: GrpcStatusCode.CANCELLED,
        statusMessage: 'Stream cancelled',
      });
    },
    done,
  };
}

/**
 * Server-streaming over gRPC-Web via the Worker's `/api/grpc-web` NDJSON relay.
 * Same contract as startConnectServerStream: errors surface as an iterator
 * throw and `done` always resolves with the final status.
 */
function startGrpcWebServerStream<TIn, TOut>(
  args: StartGrpcStreamArgs
): GrpcStreamingHandle<TIn, TOut> {
  const { spec, method, registry } = prepareGrpcWebCall(
    args.request,
    args.resolveVariables,
    args.timeoutMs ?? DEFAULT_TIMEOUT,
    {
      ...(args.descriptors?.length ? { descriptors: args.descriptors } : {}),
      ...(args.protoContent ? { protoContent: args.protoContent } : {}),
    }
  );
  const controller = new AbortController();
  let resolveDone!: (v: GrpcStreamFinal) => void;
  const done = new Promise<GrpcStreamFinal>((res) => {
    resolveDone = res;
  });
  let headers: Record<string, string> = {};
  let consumed = false;

  async function* iterate(): AsyncIterable<TOut> {
    if (consumed) throw new Error('Stream messages can only be iterated once');
    consumed = true;
    try {
      let decodeError: unknown;
      for await (const ev of streamGrpcWebViaWorker(spec, controller.signal)) {
        if (ev.type === 'headers') {
          headers = ev.headers;
        } else if (ev.type === 'message') {
          // After a bad message stop yielding but keep draining so the
          // terminal status and trailers still reach `done`.
          if (decodeError !== undefined) continue;
          let decoded: TOut;
          try {
            decoded = decodeGrpcWebMessage(method, ev.data) as TOut;
          } catch (error: unknown) {
            decodeError = error;
            continue;
          }
          yield decoded;
        } else {
          let status = ev.grpcStatus as GrpcStatusCode;
          let statusMessage = ev.grpcMessage;
          if (decodeError !== undefined && status === GrpcStatusCode.OK) {
            // The server succeeded but a reply was undecodable: fail locally,
            // keeping the received trailers.
            const reason = decodeError instanceof Error ? decodeError.message : String(decodeError);
            status = GrpcStatusCode.INTERNAL;
            statusMessage = `Failed to decode gRPC-Web response message: ${reason}`;
          }
          const statusDetails = grpcWebStatusDetails(ev, registry);
          resolveDone({
            headers,
            trailers: ev.trailers,
            status,
            ...(statusMessage ? { statusMessage } : {}),
            ...(statusDetails ? { statusDetails } : {}),
          });
          if (status !== GrpcStatusCode.OK) {
            throw new GrpcClientError(
              statusMessage || GrpcStatusCodeName[status] || 'Stream error',
              status
            );
          }
          return;
        }
      }
      // Relay closed with no terminal event: surface a pending decode error as-is.
      if (decodeError !== undefined) throw decodeError;
      resolveDone({
        headers,
        trailers: {},
        status: GrpcStatusCode.INTERNAL,
        statusMessage: 'gRPC-Web stream ended without a status',
      });
    } catch (err) {
      if (controller.signal.aborted) {
        resolveDone({
          headers,
          trailers: {},
          status: GrpcStatusCode.CANCELLED,
          statusMessage: 'Stream cancelled',
        });
        return;
      }
      // Relay/transport/decode failure before a terminal event: still settle
      // `done` (no-op if an `end` event already did) so awaiting callers finish.
      resolveDone({
        headers,
        trailers: {},
        status: err instanceof GrpcClientError ? err.statusCode : GrpcStatusCode.UNKNOWN,
        statusMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  return {
    messages: iterate(),
    async send() {
      throw new Error('send() is not supported for server-streaming methods');
    },
    closeSend() {
      // no-op for server-streaming
    },
    cancel() {
      controller.abort();
      resolveDone({
        headers: {},
        trailers: {},
        status: GrpcStatusCode.CANCELLED,
        statusMessage: 'Stream cancelled',
      });
    },
    done,
  };
}

// ---------------------------------------------------------------------------
// Electron IPC interactive streaming (client-streaming & bidirectional-streaming)
// ---------------------------------------------------------------------------

class AsyncMessageQueue<T> {
  private buffer: Array<{ value: T } | { error: Error } | 'done'> = [];
  private waiters: Array<() => void> = [];
  private finished = false;

  push(value: T): void {
    this.buffer.push({ value });
    this.notify();
  }

  fail(err: Error): void {
    if (this.finished) return;
    this.buffer.push({ error: err });
    this.finished = true;
    this.notify();
  }

  close(): void {
    if (this.finished) return;
    this.buffer.push('done');
    this.finished = true;
    this.notify();
  }

  private notify(): void {
    const ws = this.waiters.splice(0);
    ws.forEach((w) => w());
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    while (true) {
      while (this.buffer.length > 0) {
        const item = this.buffer.shift()!;
        if (item === 'done') return;
        if ('error' in item) throw item.error;
        yield item.value;
      }
      if (this.finished) return;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }
}

function startElectronInteractiveStream<TIn, TOut>(
  args: StartGrpcStreamArgs
): GrpcStreamingHandle<TIn, TOut> {
  const api = getElectronAPI();
  if (!api) throw new Error('Electron API not available');

  // A fresh id per stream, never request.id: main keys active streams by this
  // id, so two streams on one request (Invoke + Web stream panel) would make
  // main reject the second on the shared error channel — killing the first
  // stream's renderer handle while its call keeps running.
  const requestId = crypto.randomUUID();
  const queue = new AsyncMessageQueue<TOut>();

  let doneResolve!: (v: GrpcStreamFinal) => void;
  const done = new Promise<GrpcStreamFinal>((res) => {
    doneResolve = res;
  });

  const prepared = prepareGrpcRequest(args.request, args.resolveVariables, {
    descriptors: args.descriptors,
    protoContent: args.protoContent,
    protoFileName: args.protoFileName,
  });
  const authMetadata = buildAuthMetadata(args.request.auth);
  // #944: in warn / off mode unknown keys are dropped here, so main's strict
  // encoder only ever rejects them in block mode.
  const lenientInput =
    grpcUnknownFieldsMode() === 'block' ? null : resolveInputMessage(args.request, args);
  const wireProtocol = desktopWireProtocol(args.request.wireProtocol);

  let cancelled = false;

  // The main process sends `{ status, details, headers, trailers }` on both the
  // status and error channels (see electron/main/handlers/grpc-handler.ts). Read those
  // keys — the previous code read `s.code` / `err.message`, which never matched
  // the payload, so the real status was lost and headers/trailers were dropped.
  type StreamEventPayload = {
    status?: number;
    details?: string;
    headers?: Record<string, string>;
    trailers?: Record<string, string>;
    statusDetails?: GrpcStatusDetail[];
  };

  const onData = (data: unknown) => {
    if (!cancelled) queue.push(data as TOut);
  };
  const onError = (payload: unknown) => {
    if (cancelled) return;
    const p = (payload ?? {}) as StreamEventPayload;
    const status = (p.status ?? GrpcStatusCode.UNKNOWN) as GrpcStatusCode;
    const message = p.details || GrpcStatusCodeName[status] || 'Stream error';
    // The error surfaces through the messages iterator (queue.fail throws there).
    // `done` always resolves — carrying the gRPC status + trailers — so a caller
    // that doesn't await it after the iterator throws can't trigger an unhandled
    // rejection.
    queue.fail(new Error(message));
    doneResolve({
      headers: p.headers ?? {},
      trailers: p.trailers ?? {},
      status,
      statusMessage: message,
      ...(Array.isArray(p.statusDetails) && p.statusDetails.length > 0
        ? { statusDetails: p.statusDetails }
        : {}),
    });
    cleanup();
  };
  const onStatus = (payload: unknown) => {
    if (cancelled) return;
    const p = (payload ?? {}) as StreamEventPayload;
    queue.close();
    doneResolve({
      headers: p.headers ?? {},
      trailers: p.trailers ?? {},
      status: (p.status ?? GrpcStatusCode.OK) as GrpcStatusCode,
      statusMessage: p.details,
    });
    cleanup();
  };

  const dataChannel = eventChannel(EVENT_PREFIX.grpc.data, requestId);
  const errorChannel = eventChannel(EVENT_PREFIX.grpc.error, requestId);
  const statusChannel = eventChannel(EVENT_PREFIX.grpc.status, requestId);

  const cleanup = () => {
    api.grpc.removeListener(dataChannel, onData);
    api.grpc.removeListener(errorChannel, onError);
    api.grpc.removeListener(statusChannel, onStatus);
  };

  api.grpc.on(dataChannel, onData);
  api.grpc.on(errorChannel, onError);
  api.grpc.on(statusChannel, onStatus);

  // Per-host TLS trust / mTLS material so a self-signed / private-CA / mTLS
  // gRPC server connects instead of failing the handshake.
  const tls = resolveGrpcTls(prepared.url);

  try {
    api.grpc.startStream({
      id: requestId,
      url: prepared.url,
      service: args.request.service,
      method: args.request.method,
      methodType: args.request.methodType,
      metadata: normalizeBinaryMetadata({ ...prepared.metadata, ...authMetadata }),
      message: withoutUnknownFields(lenientInput, prepared.message),
      // Send descriptors (reflection) and/or proto text (upload); the main
      // process prefers descriptors. One of them must be present.
      ...(args.descriptors?.length ? { descriptors: args.descriptors } : {}),
      ...(args.protoContent ? { protoContent: args.protoContent } : {}),
      ...(args.protoFileName ? { protoFileName: args.protoFileName } : {}),
      ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
      ...(args.useCompression !== undefined ? { useCompression: args.useCompression } : {}),
      ...(wireProtocol ? { wireProtocol } : {}),
      ...(grpcAuthNeedsMainSideApply(args.request.auth) ? { auth: args.request.auth } : {}),
      // resolveGrpcTls already omits absent keys, so spread it whole.
      ...(tls ?? {}),
    });
  } catch (err) {
    cleanup();
    throw err;
  }

  return {
    messages: queue[Symbol.asyncIterator](),
    async send(message: TIn) {
      api.grpc.sendMessage(requestId, withoutUnknownFields(lenientInput, message));
    },
    closeSend() {
      api.grpc.endStream(requestId);
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      api.grpc.cancelStream(requestId);
      cleanup();
      queue.close();
      doneResolve({
        headers: {},
        trailers: {},
        status: GrpcStatusCode.CANCELLED,
        statusMessage: 'Stream cancelled',
      });
    },
    done,
  };
}

// ---------------------------------------------------------------------------
// Test factory — injects a synthetic transport without Electron or fetch
// ---------------------------------------------------------------------------

export interface TestInteractiveStreamOptions<TIn, TOut = unknown> {
  methodType: 'client-streaming' | 'bidirectional-streaming';
  onSend?: (message: TIn) => void;
  onEnd?: () => void;
  inboundMessages?: TOut[];
}

export function createInteractiveGrpcStreamForTest<TIn = unknown, TOut = unknown>(
  opts: TestInteractiveStreamOptions<TIn, TOut>
): GrpcStreamingHandle<TIn, TOut> {
  const queue = new AsyncMessageQueue<TOut>();
  // Pre-load any inbound messages for bidi tests
  for (const msg of opts.inboundMessages ?? []) {
    queue.push(msg);
  }

  let doneResolve!: (v: GrpcStreamFinal) => void;
  const done = new Promise<GrpcStreamFinal>((res) => {
    doneResolve = res;
  });

  return {
    messages: queue[Symbol.asyncIterator](),
    async send(message: TIn) {
      opts.onSend?.(message);
    },
    closeSend() {
      opts.onEnd?.();
      queue.close();
      doneResolve({ headers: {}, trailers: {}, status: GrpcStatusCode.OK });
    },
    cancel() {
      queue.close();
      doneResolve({
        headers: {},
        trailers: {},
        status: GrpcStatusCode.CANCELLED,
        statusMessage: 'cancelled',
      });
    },
    done,
  };
}
