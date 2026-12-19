import { type DescMethod, fromBinary } from '@bufbuild/protobuf';
import { executeConnectServerStream } from '@shared/protocol/grpc-connect-stream';
import { outputToJson } from '@shared/protocol/grpc-registry';
import { GrpcStatusCode, GrpcStatusCodeName } from '@shared/protocol/grpc-status';
import { base64ToBytes } from '@shared/protocol/grpc-web-framing';
import {
  executeGrpcWebProxy,
  type GrpcWebEndEvent,
  type GrpcWebFormat,
} from '@shared/protocol/grpc-web-proxy';
import { MAX_RESPONSE_SIZE } from '@shared/protocol/proxy-limits';
import {
  StreamMessageBuffer,
  type StreamRetentionLimits,
  utf8Bytes,
} from '@shared/protocol/stream-retention';
import type { Fetcher } from '@shared/protocol/types';
import { failureLabel, sharedCoreFailure } from './failure';
import type { ExecuteOptions, ExecuteOutcome } from './types';

/**
 * gRPC streaming in the CLI (#1099). Server streams run on both wires the CLI
 * speaks: gRPC-Web (shared `executeGrpcWebProxy`, protobuf decoded with the
 * saved schema) and Connect (shared `executeConnectServerStream`, JSON). The
 * inbound messages are collected until the trailers, and the result is shaped
 * like the app's streaming run (`grpcStreamRun.ts`): the body is the JSON array
 * of messages (a client stream's one reply on its own) and test scripts get
 * them parsed as `rs.response.messages`.
 *
 * Client and bidi streams run over Connect only (gRPC-Web has no client
 * streaming), half-duplex as the app's collection runner does: every outbound
 * message (a top-level JSON array = one message per element) is sent, the
 * stream is half-closed, then the replies are read. They go over HTTP/2
 * (`h2UndiciFetcher`), which Connect servers require for bidi.
 *
 * Bounded with the app's own window (`shared/protocol/stream-retention`): the
 * most recent 1000 messages / 10 MB of JSON are kept, the rest counted as
 * dropped. The wire total is capped by the shared core (RESOURCE_EXHAUSTED),
 * and the call deadline is the request's or `--timeout`, as for unary.
 */

/** One event of either shared stream core; `data` is base64 protobuf (gRPC-Web) or JSON (Connect). */
type ServerStreamEvent =
  | { type: 'headers'; headers: Record<string, string> }
  | { type: 'message'; data: unknown }
  | GrpcWebEndEvent;

export interface ServerStreamCall {
  events: AsyncIterable<ServerStreamEvent>;
  cancel: () => void;
}

export interface CollectedServerStream {
  headers: Record<string, string>;
  end: GrpcWebEndEvent;
  /** A `headers` event arrived: the server answered over HTTP. */
  answered: boolean;
  messages: unknown[];
  received: number;
  dropped: number;
}

/**
 * Classify a stream end the shared core produced itself: no HTTP answer and
 * UNAVAILABLE / DEADLINE_EXCEEDED is a transport failure; RESOURCE_EXHAUSTED
 * with no trailers is the CLI's response-size cap (a server-sent status always
 * carries trailers), a refusal.
 */
export function grpcWebFailure(
  end: GrpcWebEndEvent,
  answered: boolean
): Pick<ExecuteOutcome, 'refused' | 'transportError'> {
  const coreVerdict = Object.keys(end.trailers).length === 0;
  if (
    !answered &&
    (end.grpcStatus === GrpcStatusCode.UNAVAILABLE ||
      end.grpcStatus === GrpcStatusCode.DEADLINE_EXCEEDED)
  ) {
    return { transportError: true };
  }
  if (coreVerdict && end.grpcStatus === GrpcStatusCode.RESOURCE_EXHAUSTED) return { refused: true };
  return {};
}

function internalEnd(message: string, size: number): GrpcWebEndEvent {
  return {
    type: 'end',
    grpcStatus: GrpcStatusCode.INTERNAL,
    grpcStatusText: GrpcStatusCodeName[GrpcStatusCode.INTERNAL] ?? 'INTERNAL',
    grpcMessage: message,
    trailers: {},
    size,
  };
}

/**
 * Drain a server stream into the retained window. A message that fails to
 * decode ends the call with INTERNAL (and cancels the upstream); an abort of
 * `signal` cancels it, so the core ends it with CANCELLED.
 */
export async function collectServerStream(
  call: ServerStreamCall,
  decode: (data: unknown) => unknown,
  signal?: AbortSignal,
  limits?: StreamRetentionLimits
): Promise<CollectedServerStream> {
  const onAbort = () => call.cancel();
  if (signal?.aborted) call.cancel();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const buffer = new StreamMessageBuffer<unknown>(limits);
  let headers: Record<string, string> = {};
  let answered = false;
  let received = 0;
  let end: GrpcWebEndEvent | undefined;
  try {
    for await (const event of call.events) {
      if (event.type === 'headers') {
        answered = true;
        headers = event.headers;
      } else if (event.type === 'message') {
        received += 1;
        let msg: unknown;
        try {
          msg = decode(event.data);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          call.cancel();
          end = internalEnd(`Failed to decode stream message #${received}: ${reason}`, 0);
          break;
        }
        buffer.push(msg, utf8Bytes(JSON.stringify(msg) ?? 'null'));
      } else {
        end = event;
        break;
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  const kept = buffer.snapshot();
  return {
    headers,
    end: end ?? internalEnd('gRPC stream ended without a status', 0),
    answered,
    messages: kept.items,
    received,
    dropped: kept.dropped,
  };
}

/** The outcome of a finished server stream, shaped like the app's streaming response. */
export function serverStreamOutcome(
  collected: CollectedServerStream,
  start: number,
  opts: Pick<ExecuteOptions, 'proxy'>,
  /** A client stream answers with exactly one message: the body is that message, as in the app. */
  clientStreaming = false
): ExecuteOutcome {
  const { end, messages } = collected;
  const passed = end.grpcStatus === GrpcStatusCode.OK;
  const reason = end.grpcMessage ?? end.grpcStatusText;
  const body =
    clientStreaming && messages.length === 1
      ? messages[0]
      : messages.length === 0 && !passed
        ? { error: reason }
        : messages;
  return {
    ...grpcWebFailure(end, collected.answered),
    status: passed ? 200 : 500,
    passed,
    durationMs: Date.now() - start,
    bodyBytes: end.size,
    responseHeaders: collected.headers,
    responseTrailers: end.trailers,
    responseBody: JSON.stringify(body),
    grpcStatus: {
      code: end.grpcStatus,
      message: end.grpcStatusText,
      ...(end.statusDetails?.length ? { details: end.statusDetails } : {}),
    },
    grpcStream: {
      messages,
      received: collected.received,
      retained: messages.length,
      dropped: collected.dropped,
    },
    ...(passed
      ? {}
      : {
          errorMessage: `gRPC ${end.grpcStatusText}${end.grpcMessage ? `: ${failureLabel(end.grpcMessage, Boolean(opts.proxy))}` : ''}`,
        }),
  };
}

export interface ServerStreamTarget {
  url: string;
  service: string;
  method: string;
  metadata: Record<string, string>;
  timeout: number;
}

function coreRefusal(status: number, error: string, start: number, proxy: boolean) {
  return {
    status,
    passed: false,
    durationMs: Date.now() - start,
    bodyBytes: 0,
    errorMessage: failureLabel(error, proxy),
    ...sharedCoreFailure(status, error),
  } satisfies ExecuteOutcome;
}

/** Server streaming over gRPC-Web: `encoded` is the base64 protobuf request. */
export async function executeGrpcWebServerStream(
  target: ServerStreamTarget,
  method: DescMethod,
  encoded: string,
  format: GrpcWebFormat,
  fetcher: Fetcher,
  opts: ExecuteOptions,
  start: number
): Promise<ExecuteOutcome> {
  const result = executeGrpcWebProxy(
    { ...target, message: encoded, format, serverStreaming: true },
    fetcher,
    {
      allowLocalhost: opts.allowLocalhost,
      allowPrivateIPs: opts.allowPrivateIps === true,
      // The CLI buffers the whole stream, so it keeps a whole-stream cap.
      maxStreamResponseBytes: MAX_RESPONSE_SIZE,
    }
  );
  if (!result.ok) {
    return coreRefusal(result.status, result.payload.error, start, Boolean(opts.proxy));
  }
  const collected = await collectServerStream(
    result,
    (data) => outputToJson(method, fromBinary(method.output, base64ToBytes(String(data)))),
    opts.signal
  );
  return serverStreamOutcome(collected, start, opts);
}

/**
 * A stream over the Connect protocol (JSON, schema-less like Connect unary):
 * `{ message }` for a server stream, `{ messages, clientStreaming }` for a
 * half-duplex client / bidi stream.
 */
export async function executeConnectStream(
  target: ServerStreamTarget,
  outbound: { message: unknown } | { messages: unknown[]; clientStreaming: boolean },
  fetcher: Fetcher,
  opts: ExecuteOptions,
  start: number
): Promise<ExecuteOutcome> {
  const payload = 'messages' in outbound ? { messages: outbound.messages } : outbound;
  const result = executeConnectServerStream({ ...target, ...payload }, fetcher, {
    allowLocalhost: opts.allowLocalhost,
    allowPrivateIPs: opts.allowPrivateIps === true,
  });
  if (!result.ok) {
    return coreRefusal(result.status, result.payload.error, start, Boolean(opts.proxy));
  }
  const collected = await collectServerStream(result, (data) => data, opts.signal);
  const clientStreaming = 'clientStreaming' in outbound && outbound.clientStreaming;
  return serverStreamOutcome(collected, start, opts, clientStreaming);
}
