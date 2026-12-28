import { create, type MessageInitShape, toBinary } from '@bufbuild/protobuf';
import { FileDescriptorProtoSchema } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError, createConnectRouter } from '@connectrpc/connect';
import { createFetchHandler } from '@connectrpc/connect/protocol';
import { bytesToBase64 } from '@shared/protocol/crypto-utils';
import { GrpcStatusCode } from '@shared/protocol/grpc-status';
import { encodeGrpcWebFrame, GRPC_WEB_TRAILER_FLAG } from '@shared/protocol/grpc-web-framing';
import {
  mirrorMetadata,
  setCountTrailer,
  slowSpec,
  throwIfTriggered,
} from '../../e2e/mocks/echoTriggers';
import {
  EchoReplySchema,
  EchoService,
  EchoSummarySchema,
  file_echo,
} from '../../e2e/mocks/proto/gen/echo_pb';
import {
  ServerReflection,
  type ServerReflectionRequest,
  ServerReflectionResponseSchema,
} from '../../e2e/mocks/proto/gen/grpc/reflection/v1/reflection_pb';
import { MAX_BODY_BYTES, readTextCapped } from '../limits';

const COUNT_MIN = 1;
const COUNT_MAX = 10;
/** A client's stream can stay open, and a short request can ask for a longer reply. */
const MAX_STREAM_MESSAGES = 1_000;

async function* limitMessages<T>(messages: AsyncIterable<T>): AsyncGenerator<T> {
  let count = 0;
  for await (const message of messages) {
    if (++count > MAX_STREAM_MESSAGES) {
      const reason = `more than ${MAX_STREAM_MESSAGES} messages in one call`;
      throw new ConnectError(reason, Code.ResourceExhausted);
    }
    yield message;
  }
}

/**
 * The request with a body that fails once a call has sent more than 1 MB in total.
 * The router's `readMaxBytes` bounds single messages, by the length they declare.
 */
function limitBody(request: Request): Request {
  if (!request.body) return request;
  let size = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) {
        throw new ConnectError('call is over 1 MB', Code.ResourceExhausted);
      }
      controller.enqueue(chunk);
    },
  });
  // Node needs `duplex` for a streamed body; the Workers types do not know it.
  const init = { body: request.body.pipeThrough(counter), duplex: 'half' };
  return new Request(request, init);
}

// Service list and file descriptor bytes are derived from the generated
// descriptor so they stay in sync with the proto schema automatically.
const REFLECTION_SERVICES = file_echo.services.map((s) => ({ name: s.typeName }));

const FILE_DESCRIPTOR_BYTES = toBinary(FileDescriptorProtoSchema, file_echo.proto);
const FILE_DESCRIPTOR_B64 = bytesToBase64(FILE_DESCRIPTOR_BYTES);

type ReflectionMessageResponseInit = MessageInitShape<
  typeof ServerReflectionResponseSchema
>['messageResponse'];

function reflectionMessageResponse(req: ServerReflectionRequest): ReflectionMessageResponseInit {
  switch (req.messageRequest.case) {
    case 'listServices':
      return { case: 'listServicesResponse', value: { service: REFLECTION_SERVICES } };
    case 'fileContainingSymbol':
    case 'fileByFilename':
      return {
        case: 'fileDescriptorResponse',
        value: { fileDescriptorProto: [FILE_DESCRIPTOR_BYTES] },
      };
    default:
      return {
        case: 'errorResponse',
        value: {
          errorCode: GrpcStatusCode.NOT_FOUND,
          errorMessage: `unsupported reflection request: ${req.messageRequest.case ?? 'empty'}`,
        },
      };
  }
}

// Native gRPC never arrives unconverted (see `connectEcho`). Refuse it if it does,
// because its status would need HTTP trailers that a Worker cannot send.
const router = createConnectRouter({ grpc: false, readMaxBytes: MAX_BODY_BYTES })
  .service(EchoService, {
    async unaryEcho(req, ctx) {
      mirrorMetadata(ctx);
      throwIfTriggered(req.message);
      setCountTrailer(ctx, 1);
      return create(EchoReplySchema, { message: `echo: ${req.message}`, index: 0 });
    },
    async *serverStreamingEcho(req, ctx) {
      mirrorMetadata(ctx);
      throwIfTriggered(req.message);
      const count = Math.min(Math.max(req.count, COUNT_MIN), COUNT_MAX);
      const { delayMs, body } = slowSpec(req.message);
      for (let i = 0; i < count; i++) {
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        // Deadline or cancel: end with that status, not a short success.
        ctx.signal.throwIfAborted();
        yield create(EchoReplySchema, { message: `echo: ${body}`, index: i });
      }
      setCountTrailer(ctx, count);
    },
    async clientStreamingEcho(reqs, ctx) {
      mirrorMetadata(ctx);
      const parts: string[] = [];
      for await (const req of limitMessages(reqs)) {
        throwIfTriggered(req.message);
        parts.push(req.message);
      }
      setCountTrailer(ctx, parts.length);
      return create(EchoSummarySchema, {
        messageCount: parts.length,
        concatenated: parts.join('|'),
      });
    },
    async *bidirectionalEcho(reqs, ctx) {
      mirrorMetadata(ctx);
      let idx = 0;
      for await (const req of limitMessages(reqs)) {
        throwIfTriggered(req.message);
        yield create(EchoReplySchema, { message: `echo: ${req.message}`, index: idx++ });
      }
      setCountTrailer(ctx, idx);
    },
  })
  // Server reflection (v1) for every protocol the router speaks.
  .service(ServerReflection, {
    async *serverReflectionInfo(reqs) {
      for await (const req of limitMessages(reqs)) {
        yield create(ServerReflectionResponseSchema, {
          originalRequest: req,
          messageResponse: reflectionMessageResponse(req),
        });
      }
    },
  });

const REFLECTION_V1_PATH = '/grpc.reflection.v1.ServerReflection/ServerReflectionInfo';

const handlers = new Map(
  router.handlers.map((handler) => [handler.requestPath, createFetchHandler(handler)])
);
const SERVICE_PATH_PREFIXES = [`/${EchoService.typeName}/`, `/${ServerReflection.typeName}/`];

interface ReflectionBody {
  listServices?: string;
  fileContainingSymbol?: string;
  fileByFilename?: string;
}

function reflectionResponse(body: ReflectionBody): Record<string, unknown> {
  if ('listServices' in body) {
    return { listServicesResponse: { service: REFLECTION_SERVICES } };
  }
  if ('fileContainingSymbol' in body || 'fileByFilename' in body) {
    return { fileDescriptorResponse: { fileDescriptorProto: [FILE_DESCRIPTOR_B64] } };
  }
  return {};
}

/**
 * UNIMPLEMENTED in the caller's own protocol. gRPC-Web carries it in a trailer
 * frame, which Cloudflare turns into HTTP/2 trailers for a native gRPC client.
 * Connect uses HTTP 404 with an error body.
 */
function unimplemented(path: string, mediaType: string): Response {
  const message = `unknown method ${path}`;
  if (mediaType === 'application/grpc-web' || mediaType.startsWith('application/grpc-web+')) {
    const trailers = `grpc-status: ${GrpcStatusCode.UNIMPLEMENTED}\r\ngrpc-message: ${encodeURIComponent(message)}\r\n`;
    const frame = encodeGrpcWebFrame(new TextEncoder().encode(trailers), GRPC_WEB_TRAILER_FLAG);
    // A stream, so no Content-Length is set: with one, Cloudflare passes the
    // trailer frame to native clients as a message.
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(frame);
        controller.close();
      },
    });
    return new Response(body, { headers: { 'content-type': mediaType } });
  }
  return Response.json({ code: 'unimplemented', message }, { status: 404 });
}

/**
 * Serves Connect and gRPC-Web. Native gRPC arrives here as gRPC-Web too:
 * Cloudflare converts it at the edge, both ways, once gRPC is enabled on the
 * zone (https://developers.cloudflare.com/workers/runtime-apis/grpc/).
 * Returns null when the request is not an RPC.
 */
export async function connectEcho(req: Request): Promise<Response | null> {
  const { pathname } = new URL(req.url);
  const mediaType =
    (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';

  // LEGACY plain-JSON reflection shim, kept only for web builds that predate
  // #875. The Worker proxy (shared/protocol/grpc-reflection-proxy.ts) now
  // sends Connect streaming framing (application/connect+json), which falls
  // through to the router's real ServerReflection service below — exactly
  // what any standard Connect server sees. Safe to delete once old clients age out.
  if (pathname === REFLECTION_V1_PATH && mediaType === 'application/json') {
    if (req.method !== 'POST') return new Response(null, { status: 405 });
    const text = await readTextCapped(req);
    if (text === null) return Response.json({ error: 'body too large' }, { status: 413 });
    let reflBody: ReflectionBody;
    try {
      reflBody = JSON.parse(text) as ReflectionBody;
    } catch {
      return Response.json({ error: 'invalid JSON' }, { status: 400 });
    }
    return Response.json(reflectionResponse(reflBody));
  }

  const handler = handlers.get(pathname);
  if (handler) return handler(limitBody(req));

  const isRpc =
    /^application\/(grpc|connect\+)/.test(mediaType) ||
    SERVICE_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  return isRpc ? unimplemented(pathname, mediaType) : null;
}
