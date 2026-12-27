import { readFileSync } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { createServer as createHttp1Server } from 'node:http';
import {
  createServer as createH2cServer,
  type Http2Server,
  type ServerHttp2Session,
} from 'node:http2';
import { resolve as resolvePath } from 'node:path';
import { create, type DescService } from '@bufbuild/protobuf';
import type { ConnectRouter as ConnectRouterType, HandlerContext } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { registryFromProtoText } from '../../shared/protocol/grpc-registry';
import {
  applyCors,
  bindLocalhost,
  closeServer,
  handlePreflight,
  readJson,
} from '../utils/serverHelpers';
import { mirrorMetadata, setCountTrailer, slowSpec, throwIfTriggered } from './echoTriggers';
import {
  EchoReplySchema,
  type EchoRequest,
  EchoService,
  EchoSummarySchema,
} from './proto/gen/echo_pb';

export { FAIL_TRIGGERS, slowMessage } from './echoTriggers';

export interface MockGrpcServerHandle {
  port: number;
  url: string;
  h2cUrl: string;
  /** Same services mounted under {@link GRPC_PATH_PREFIX} (path-routed gateway). */
  prefixedUrl: string;
  /**
   * An endpoint that behaves like a native-gRPC-only server (grpc-go): any
   * non-`application/grpc` request gets HTTP 415 with a text body.
   */
  nativeOnlyUrl: string;
  /** Request headers of the most recent RPC (lower-cased, as Node reports them). */
  lastRequestHeaders: () => IncomingHttpHeaders;
  close: () => Promise<void>;
  unaryCount: () => number;
  serverStreamCount: () => number;
  clientStreamCount: () => number;
  bidiCount: () => number;
  reflectionCount: () => number;
  reset: () => void;
}

interface Counters {
  unary: number;
  serverStream: number;
  clientStream: number;
  bidi: number;
  reflection: number;
}

function registerRoutes(router: ConnectRouterType, counters: Counters): void {
  router.service(EchoService, {
    async unaryEcho(req: EchoRequest, ctx: HandlerContext) {
      counters.unary += 1;
      throwIfTriggered(req.message);
      mirrorMetadata(ctx);
      setCountTrailer(ctx, 1);
      return create(EchoReplySchema, { message: `echo: ${req.message}`, index: 0 });
    },
    async *serverStreamingEcho(req: EchoRequest, ctx: HandlerContext) {
      counters.serverStream += 1;
      throwIfTriggered(req.message);
      const total = Math.min(Math.max(req.count || 3, 1), 10);
      mirrorMetadata(ctx);
      setCountTrailer(ctx, total);
      // SLOW_<ms>:<body> inserts a delay between yields so deadline tests
      // can exercise client-side cancellation.
      const { delayMs, body } = slowSpec(req.message);
      for (let i = 0; i < total; i += 1) {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        if (ctx.signal.aborted) return;
        yield create(EchoReplySchema, { message: `echo[${i}]: ${body}`, index: i });
      }
    },
    async clientStreamingEcho(reqs: AsyncIterable<EchoRequest>, ctx: HandlerContext) {
      counters.clientStream += 1;
      const buffered: string[] = [];
      for await (const r of reqs) {
        throwIfTriggered(r.message);
        buffered.push(r.message);
      }
      mirrorMetadata(ctx);
      setCountTrailer(ctx, buffered.length);
      return create(EchoSummarySchema, {
        messageCount: buffered.length,
        concatenated: buffered.join('|'),
      });
    },
    async *bidirectionalEcho(reqs: AsyncIterable<EchoRequest>, ctx: HandlerContext) {
      counters.bidi += 1;
      let i = 0;
      for await (const r of reqs) {
        throwIfTriggered(r.message);
        if (ctx.signal.aborted) return;
        yield create(EchoReplySchema, { message: `echo: ${r.message}`, index: i });
        i += 1;
      }
      mirrorMetadata(ctx);
      setCountTrailer(ctx, i);
    },
  });
}

/** Path prefix the prefixed mount answers under (see `prefixedUrl`). */
export const GRPC_PATH_PREFIX = '/api/rpc';
const NATIVE_ONLY_PREFIX = '/native-only';

/** `edge.v1.EdgeService` — compiled at runtime from `proto/edge.proto`. */
export const EDGE_PROTO = readFileSync(resolvePath(__dirname, 'proto/edge.proto'), 'utf8');
export const EDGE_SERVICE = 'edge.v1.EdgeService';
const edgeRegistry = registryFromProtoText(EDGE_PROTO, 'edge.proto');
const EdgeService = edgeRegistry.getService(EDGE_SERVICE) as DescService;
const EdgeEnvelope = edgeRegistry.getMessage('edge.v1.Envelope')!;

function registerEdgeRoutes(router: ConnectRouterType): void {
  router.service(EdgeService, {
    wrap: (req: unknown) => req,
    get_item: (req: { note: string }) => create(EdgeEnvelope, { note: `got ${req.note}` }),
  } as never);
}

const REFLECTION_PATHS = [
  '/grpc.reflection.v1.ServerReflection/ServerReflectionInfo',
  '/grpc.reflection.v1alpha.ServerReflection/ServerReflectionInfo',
];

function isReflectionPath(url: string): boolean {
  return REFLECTION_PATHS.some((p) => url.startsWith(p));
}

export async function startMockGrpcServer(): Promise<MockGrpcServerHandle> {
  const counters: Counters = { unary: 0, serverStream: 0, clientStream: 0, bidi: 0, reflection: 0 };

  const allRoutes = (router: ConnectRouterType) => {
    registerRoutes(router, counters);
    registerEdgeRoutes(router);
  };
  const plainHandler = connectNodeAdapter({ routes: allRoutes });
  const prefixedHandler = connectNodeAdapter({
    routes: allRoutes,
    requestPathPrefix: GRPC_PATH_PREFIX,
  });
  let lastHeaders: IncomingHttpHeaders = {};
  type AnyReq = Parameters<typeof plainHandler>[0];
  type AnyRes = Parameters<typeof plainHandler>[1];
  const connectHandler = (req: AnyReq, res: AnyRes) => {
    lastHeaders = { ...req.headers };
    const url = req.url ?? '/';
    if (url.startsWith(`${NATIVE_ONLY_PREFIX}/`)) {
      const ct = String(req.headers['content-type'] ?? '');
      if (!ct.startsWith('application/grpc') || ct.startsWith('application/grpc-web')) {
        const r = res as unknown as import('node:http').ServerResponse;
        r.writeHead(415, { 'content-type': 'text/plain' });
        r.end(`invalid gRPC request content-type "${ct}"`);
        return;
      }
    }
    const handler = url.startsWith(`${GRPC_PATH_PREFIX}/`) ? prefixedHandler : plainHandler;
    handler(req, res);
  };

  // The Connect router has no ServerReflection service, so intercept reflection
  // POSTs and answer with the minimal `listServicesResponse` the UI needs. The
  // Restura Worker sends Connect streaming framing (application/connect+json,
  // #875) — answer in kind: one data envelope, then an end-stream envelope.
  // Plain application/json is still accepted for older callers.
  type ReflectionReq = Pick<import('node:http').IncomingMessage, 'method' | 'url' | 'headers'> & {
    [Symbol.asyncIterator](): AsyncIterableIterator<unknown>;
  };
  type ReflectionRes = {
    setHeader: (name: string, value: string) => unknown;
    writeHead: (status: number, headers?: Record<string, string>) => unknown;
    end: (chunk?: string | Uint8Array) => unknown;
  };

  const envelope = (flags: number, payload: unknown): Buffer => {
    const json = Buffer.from(JSON.stringify(payload));
    const header = Buffer.alloc(5);
    header.writeUInt8(flags, 0);
    header.writeUInt32BE(json.length, 1);
    return Buffer.concat([header, json]);
  };

  async function handleReflection(req: ReflectionReq, res: ReflectionRes): Promise<void> {
    counters.reflection += 1;
    res.setHeader('access-control-allow-origin', '*');
    const contentType = String(req.headers['content-type'] ?? '')
      .split(';')[0]
      ?.trim()
      .toLowerCase();

    if (contentType === 'application/connect+json') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
      const raw = Buffer.concat(chunks);
      const length = raw.length >= 5 ? raw.readUInt32BE(1) : 0;
      const body = JSON.parse(raw.subarray(5, 5 + length).toString() || '{}') as Record<
        string,
        unknown
      >;
      const reply =
        typeof body['listServices'] !== 'undefined'
          ? { listServicesResponse: { service: [{ name: 'echo.v1.EchoService' }] } }
          : {};
      res.writeHead(200, { 'content-type': 'application/connect+json' });
      res.end(Buffer.concat([envelope(0, reply), envelope(0x02, {})]));
      return;
    }

    const body = await readJson<Record<string, unknown>>(req as never);
    if (body && typeof body['listServices'] !== 'undefined') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ listServicesResponse: { service: [{ name: 'echo.v1.EchoService' }] } })
      );
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({}));
  }

  // HTTP/1.1 — used by the Restura Worker (Connect-RPC JSON over HTTP/1.1)
  // and by Connect transports for unary + server-streaming.
  const http1 = createHttp1Server((req, res) => {
    const url = req.url ?? '/';
    applyCors(res, { methods: 'POST,OPTIONS' });
    if (handlePreflight(req, res)) return;
    if (isReflectionPath(url)) {
      void handleReflection(req as unknown as ReflectionReq, res as unknown as ReflectionRes).catch(
        (err) => {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: (err as Error).message }));
        }
      );
      return;
    }
    connectHandler(req, res);
  });

  // h2c (HTTP/2 cleartext) — required by gRPC binary framing for client &
  // bidirectional streaming. Same Connect handler is universal across http/http2.
  const h2c: Http2Server = createH2cServer((req, res) => {
    if (isReflectionPath(req.url ?? '/')) {
      void handleReflection(req as unknown as ReflectionReq, res as unknown as ReflectionRes).catch(
        (err) => {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: (err as Error).message }));
        }
      );
      return;
    }
    connectHandler(req, res);
  });

  // http2.Http2Server does not have closeAllConnections(), so closeServer()
  // alone cannot drain sessions held open by Miniflare's connection pool.
  // Track sessions explicitly and destroy them before calling close().
  const activeSessions = new Set<ServerHttp2Session>();
  h2c.on('session', (session: ServerHttp2Session) => {
    activeSessions.add(session);
    session.once('close', () => activeSessions.delete(session));
  });

  const [port, h2cPort] = await Promise.all([bindLocalhost(http1), bindLocalhost(h2c)]);

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    h2cUrl: `http://127.0.0.1:${h2cPort}`,
    prefixedUrl: `http://127.0.0.1:${port}${GRPC_PATH_PREFIX}`,
    nativeOnlyUrl: `http://127.0.0.1:${port}${NATIVE_ONLY_PREFIX}`,
    lastRequestHeaders: () => lastHeaders,
    close: async () => {
      // Stop tracking new sessions; destroy any that arrive during shutdown immediately.
      h2c.removeAllListeners('session');
      h2c.on('session', (s: ServerHttp2Session) => {
        try {
          s.destroy();
        } catch {
          /* ok */
        }
      });
      for (const session of activeSessions) {
        try {
          session.destroy();
        } catch {
          /* already destroyed */
        }
      }
      activeSessions.clear();
      await Promise.all([closeServer(http1), closeServer(h2c)]);
    },
    unaryCount: () => counters.unary,
    serverStreamCount: () => counters.serverStream,
    clientStreamCount: () => counters.clientStream,
    bidiCount: () => counters.bidi,
    reflectionCount: () => counters.reflection,
    reset: () => {
      lastHeaders = {};
      counters.unary = 0;
      counters.serverStream = 0;
      counters.clientStream = 0;
      counters.bidi = 0;
      counters.reflection = 0;
    },
  };
}
