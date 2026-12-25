/**
 * Run one gRPC stream (server / client / bidi) to completion and aggregate it
 * into a `GrpcResponse` — the transport half of the registry runner's
 * streaming path (#917). Scripts and history live in the protocol module /
 * runner; this only drives `startGrpcStream`.
 *
 * Interactive callers pass `hooks.onOpen` and own outbound sends; without it
 * the request's own message is sent (a top-level JSON array = one message per
 * element) and the outbound side half-closed, which is what a collection run
 * needs.
 */
import { parseGrpcMessageJson } from '@shared/protocol/grpc-json';
import {
  findUnknownJsonFields,
  GrpcUnknownFieldsError,
} from '@shared/protocol/grpc-unknown-fields';
import { StreamMessageBuffer, utf8Bytes } from '@shared/protocol/stream-retention';
import { v4 as uuidv4 } from 'uuid';
import type { StreamRunHooks, StreamRunInput } from '@/features/registry/types';
import type { GrpcRequest, GrpcResponse, GrpcStatusCode } from '@/types';
import { GrpcStatusCodeName } from '@/types';
import { type GrpcInputSchemaSource, lazyGrpcInputSchema } from './grpcClient';
import { substituteJsonMessage } from './grpcMessageVars';
import { type GrpcStreamFinal, startGrpcStream } from './grpcStreamingClient';
import {
  grpcUnknownFieldsMode,
  resolveInputMessage,
  schemaSourceFromSnapshot,
} from './unknownFields';

export interface GrpcStreamRunArgs {
  request: GrpcRequest;
  resolveVariables: (text: string) => string;
  signal: AbortSignal;
  hooks?: StreamRunHooks;
  protoContent?: string;
  protoFileName?: string;
  descriptors?: string[];
  timeoutMs?: number;
  useCompression?: boolean;
}

export interface GrpcStreamRunResult {
  response: GrpcResponse;
  /**
   * Inbound messages as parsed JSON (bound to `rs.response.messages`) — the
   * most recent ones only; `response.droppedMessages` counts the evicted rest.
   */
  messages: unknown[];
}

/**
 * Outbound messages for a non-interactive client / bidi stream. With `schema`
 * (the request + its schema sources) 64-bit integers are placed precisely —
 * Struct / Value numbers stay numbers (see parseGrpcMessageJson).
 */
export function outboundMessages(
  message: string,
  resolve: (t: string) => string,
  schema?: { request: Pick<GrpcRequest, 'service' | 'method' | 'schema'> } & GrpcInputSchemaSource
): unknown[] {
  if (!message.trim()) return [];
  const text = substituteJsonMessage(message, resolve);
  let parsed: unknown;
  try {
    parsed = parseGrpcMessageJson(
      text,
      schema ? lazyGrpcInputSchema(schema.request, schema) : undefined
    );
  } catch (err) {
    throw new Error(
      `Invalid JSON in request message: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * Text typed into a stream's message box, ready to send: variables filled in as
 * in the Message editor, and its keys held to the unknown-field setting.
 */
export function parseStreamInput(
  text: string,
  resolve: (t: string) => string,
  schema: { request: Pick<GrpcRequest, 'service' | 'method' | 'schema'> } & GrpcInputSchemaSource
): StreamRunInput {
  const messages = outboundMessages(text, resolve, schema);
  const { request } = schema;
  const called = { service: resolve(request.service), method: resolve(request.method) };
  const saved = schemaSourceFromSnapshot(request.schema);
  const input = resolveInputMessage(
    called,
    schema.descriptors?.length || schema.protoContent ? schema : saved
  );
  const mode = grpcUnknownFieldsMode();
  if (!input || mode === 'off') return { messages, unknownFields: [] };
  const unknown = messages.flatMap((message) => findUnknownJsonFields(input, message));
  if (unknown.length > 0 && mode === 'block') {
    throw new Error(new GrpcUnknownFieldsError(unknown, input.name).rawMessage);
  }
  return { messages, unknownFields: unknown.map((field) => field.path) };
}

export async function runGrpcStreamCall(args: GrpcStreamRunArgs): Promise<GrpcStreamRunResult> {
  const { request, signal, hooks } = args;
  const interactive = !!hooks?.onOpen;
  const isClientSide =
    request.methodType === 'client-streaming' || request.methodType === 'bidirectional-streaming';
  // Parse before opening so a bad body never leaves a half-open stream.
  const outbound =
    !interactive && isClientSide
      ? outboundMessages(request.message, args.resolveVariables, {
          request,
          descriptors: args.descriptors,
          protoContent: args.protoContent,
          protoFileName: args.protoFileName,
        })
      : [];
  if (signal.aborted) throw new DOMException('Request aborted', 'AbortError');

  const startedAt = Date.now();
  const handle = await startGrpcStream({
    request,
    resolveVariables: args.resolveVariables,
    ...(args.protoContent ? { protoContent: args.protoContent } : {}),
    ...(args.protoFileName ? { protoFileName: args.protoFileName } : {}),
    ...(args.descriptors?.length ? { descriptors: args.descriptors } : {}),
    ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
    ...(args.useCompression !== undefined ? { useCompression: args.useCompression } : {}),
  });

  const onAbort = () => handle.cancel();
  signal.addEventListener('abort', onAbort, { once: true });
  // Aborted while the stream was opening: the listener above never fires.
  if (signal.aborted) onAbort();
  // Bounded: a long-lived stream must not grow renderer memory without limit.
  const retained = new StreamMessageBuffer<{ msg: unknown; text: string }>();
  try {
    if (interactive) {
      hooks?.onOpen?.({
        parse: (text) => parseStreamInput(text, args.resolveVariables, args),
        send: (m) => handle.send(m),
        closeSend: () => handle.closeSend(),
        cancel: () => handle.cancel(),
      });
    } else if (isClientSide) {
      for (const m of outbound) await handle.send(m);
      handle.closeSend();
    }
    try {
      for await (const msg of handle.messages) {
        const text = JSON.stringify(msg) ?? 'null';
        retained.push({ msg, text }, utf8Bytes(text));
        hooks?.onMessage?.(msg);
      }
    } catch {
      // The iterator throws on a non-OK status; `done` always resolves with
      // that status + trailers, which is what the response reports.
    }
    const final = await handle.done;
    const kept = retained.snapshot();
    const messages = kept.items.map((m) => m.msg);
    const response = aggregate(request, final, kept.items, startedAt);
    if (kept.dropped > 0) response.droppedMessages = kept.dropped;
    return { response, messages };
  } catch (err) {
    // A failed send / hook must not leave the call half-open.
    handle.cancel();
    throw err;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function aggregate(
  request: GrpcRequest,
  final: GrpcStreamFinal,
  retained: Array<{ msg: unknown; text: string }>,
  startedAt: number
): GrpcResponse {
  const messages = retained.map((m) => m.msg);
  const status = final.status as GrpcStatusCode;
  const statusText = final.statusMessage || GrpcStatusCodeName[status] || 'UNKNOWN';
  const messageStrs = retained.map((m) => m.text);
  // A client stream answers with exactly one message — show it as the body.
  const bodyValue =
    request.methodType === 'client-streaming' && messages.length === 1
      ? messages[0]
      : messages.length === 0 && status !== 0
        ? { error: statusText }
        : messages;
  const body = JSON.stringify(bodyValue, null, 2);
  return {
    id: uuidv4(),
    requestId: request.id,
    status,
    statusText,
    headers: final.headers,
    body,
    size: new Blob([body]).size,
    time: Date.now() - startedAt,
    timestamp: Date.now(),
    grpcStatus: status,
    grpcStatusText: statusText,
    trailers: final.trailers,
    messages: messageStrs,
    isStreaming: true,
    ...(final.statusDetails?.length ? { statusDetails: final.statusDetails } : {}),
  };
}
