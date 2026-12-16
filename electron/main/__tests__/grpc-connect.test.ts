import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Code, ConnectError, createRouterTransport, type Transport } from '@connectrpc/connect';
import { registryFromProtoText } from '@shared/protocol/grpc-registry';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// grpc-connect imports secret-handle-store (which loads electron/electron-store
// at module init). The executor only needs unwrapSecretValueMain on the TLS
// path, which these injected-transport tests never hit — stub it out so the
// import chain stays clean.
vi.mock('../security/secret-handle-store', () => ({
  unwrapSecretValueMain: (v: unknown) => (typeof v === 'string' ? v : undefined),
}));

import {
  type ConnectStreamHandlers,
  executeConnectReflection,
  executeConnectServerStreamCollect,
  executeConnectUnary,
  reflectionProto,
  runConnectStream,
} from '../handlers/grpc-connect';
import {
  isProtocolRejectionError,
  resetProtocolFallbackStateForTests,
} from '../handlers/grpc-transport';

beforeEach(resetProtocolFallbackStateForTests);

const ECHO_PROTO = readFileSync(resolve(__dirname, '../../../e2e/mocks/proto/echo.proto'), 'utf8');
const SERVICE = 'echo.v1.EchoService';

type UnaryImpl = (
  req: { message: string; count: number },
  ctx: { requestHeader: Headers; responseHeader: Headers; responseTrailer: Headers }
) => Promise<{ message: string; index: number }> | { message: string; index: number };

function echoTransport(unaryEcho: UnaryImpl): Transport {
  const service = registryFromProtoText(ECHO_PROTO).getService(SERVICE)!;
  const notImpl = async () => {
    throw new ConnectError('unimplemented', Code.Unimplemented);
  };
  const impl = {
    unaryEcho,
    serverStreamingEcho: notImpl,
    clientStreamingEcho: notImpl,
    bidirectionalEcho: notImpl,
  };
  return createRouterTransport((router) => {
    router.service(service, impl as never);
  });
}

// google.rpc.BadRequest { field_violations: [{ field: "a", description: "b" }] }
const BAD_REQUEST_BYTES = new Uint8Array([0x0a, 0x06, 0x0a, 0x01, 0x61, 0x12, 0x01, 0x62]);

/** A server-side error carrying rich details (incoming-shape Any entries). */
function richError(code = Code.InvalidArgument): ConnectError {
  const err = new ConnectError('bad request', code);
  err.details.push({ type: 'google.rpc.BadRequest', value: BAD_REQUEST_BYTES });
  err.details.push({ type: 'acme.v1.Custom', value: new Uint8Array([1, 2]) });
  return err;
}

const EXPECTED_DETAILS = [
  {
    type: 'google.rpc.BadRequest',
    value: { fieldViolations: [{ field: 'a', description: 'b' }] },
  },
  { type: 'acme.v1.Custom', raw: 'AQI=' },
];

const baseArgs = {
  url: 'https://echo.example.com',
  dial: { ip: '127.0.0.1', port: 443, family: 4 as const },
  service: SERVICE,
  method: 'UnaryEcho',
  protoContent: ECHO_PROTO,
  message: { message: 'hi' },
  metadata: {} as Record<string, string>,
};

describe('executeConnectUnary', () => {
  it('returns OK with the response message + headers + trailers', async () => {
    const transport = echoTransport((req, ctx) => {
      ctx.responseHeader.set('x-h', '1');
      ctx.responseTrailer.set('x-t', '2');
      return { message: `echo: ${req.message}`, index: 0 };
    });
    const r = await executeConnectUnary({ ...baseArgs, transport });
    expect(r.status).toBe(0);
    expect(r.statusText).toBe('OK');
    expect(r.message).toEqual({ message: 'echo: hi', index: 0 });
    expect(r.headers['x-h']).toBe('1');
    expect(r.trailers['x-t']).toBe('2');
    expect(r.error).toBeUndefined();
  });

  it('maps a gRPC error to a non-OK status without throwing', async () => {
    const transport = echoTransport(() => {
      throw new ConnectError('nope', Code.PermissionDenied);
    });
    const r = await executeConnectUnary({ ...baseArgs, transport });
    expect(r.status).toBe(Code.PermissionDenied); // 7
    expect(r.error).toBe('nope');
  });

  it('decodes rich error details (google.rpc.BadRequest + unknown Any) (#883)', async () => {
    const transport = echoTransport(() => {
      throw richError();
    });
    const r = await executeConnectUnary({ ...baseArgs, transport });
    expect(r.status).toBe(Code.InvalidArgument);
    expect(r.statusDetails).toEqual(EXPECTED_DETAILS);
  });

  it('omits statusDetails when the error carries none', async () => {
    const transport = echoTransport(() => {
      throw new ConnectError('nope', Code.Internal);
    });
    const r = await executeConnectUnary({ ...baseArgs, transport });
    expect(r.statusDetails).toBeUndefined();
  });

  it('forwards request metadata as gRPC headers', async () => {
    let seen: string | null = null;
    const transport = echoTransport((_req, ctx) => {
      seen = ctx.requestHeader.get('x-echo-token');
      return { message: 'ok', index: 0 };
    });
    await executeConnectUnary({ ...baseArgs, transport, metadata: { 'x-echo-token': 'abc' } });
    expect(seen).toBe('abc');
  });

  it('throws a setup error for a non-unary method', async () => {
    await expect(
      executeConnectUnary({
        ...baseArgs,
        method: 'ServerStreamingEcho',
        transport: echoTransport(() => ({ message: '', index: 0 })),
      })
    ).rejects.toThrow(/not a unary method/);
  });

  it('throws a setup error when no schema is provided', async () => {
    const { protoContent: _omit, ...noSchema } = baseArgs;
    await expect(
      executeConnectUnary({
        ...noSchema,
        transport: echoTransport(() => ({ message: '', index: 0 })),
      })
    ).rejects.toThrow(/No proto source/);
  });

  it('an external abort signal cancels the in-flight call → CANCELLED (1), no retry', async () => {
    const controller = new AbortController();
    let serverSawAbort = false;
    let calls = 0;
    const transport = echoTransport(async (_req, ctx) => {
      calls++;
      const signal = (ctx as unknown as { signal: AbortSignal }).signal;
      await new Promise<void>((res) => {
        if (signal.aborted) res();
        else signal.addEventListener('abort', () => res());
        // Abort only once the server is mid-call.
        queueMicrotask(() => controller.abort());
      });
      serverSawAbort = signal.aborted;
      return { message: 'late', index: 0 };
    });
    const r = await executeConnectUnary({
      ...baseArgs,
      transport,
      fallbackTransport: transport,
      signal: controller.signal,
    });
    expect(r.status).toBe(Code.Canceled); // 1
    expect(r.statusText).toBe('CANCELLED');
    expect(r.message).toBeUndefined();
    expect(serverSawAbort).toBe(true);
    expect(calls).toBe(1);
  });

  it('an already-aborted signal settles CANCELLED without dialling', async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const transport = echoTransport(() => {
      calls++;
      return { message: 'x', index: 0 };
    });
    const r = await executeConnectUnary({ ...baseArgs, transport, signal: controller.signal });
    expect(r.status).toBe(Code.Canceled);
    expect(calls).toBe(0);
  });
});

// --- streaming -------------------------------------------------------------

type RouterImpls = Record<string, unknown>;

function echoStreamTransport(impls: RouterImpls): Transport {
  const service = registryFromProtoText(ECHO_PROTO).getService(SERVICE)!;
  const notImpl = async () => {
    throw new ConnectError('unimplemented', Code.Unimplemented);
  };
  const base = {
    unaryEcho: notImpl,
    serverStreamingEcho: notImpl,
    clientStreamingEcho: notImpl,
    bidirectionalEcho: notImpl,
  };
  return createRouterTransport((router) => {
    router.service(service, { ...base, ...impls } as never);
  });
}

interface Sink {
  messages: unknown[];
  headers: Record<string, string>;
  trailers: Record<string, string>;
  closed: { code: number; details: string; statusDetails?: unknown } | null;
  cancelled: boolean;
}

function makeSink(): { sink: Sink; handlers: ConnectStreamHandlers } {
  const sink: Sink = { messages: [], headers: {}, trailers: {}, closed: null, cancelled: false };
  return {
    sink,
    handlers: {
      onMessage: (m) => sink.messages.push(m),
      onHeaders: (h) => Object.assign(sink.headers, h),
      onTrailers: (t) => Object.assign(sink.trailers, t),
      onClose: (code, details, statusDetails) => {
        sink.closed = { code, details, statusDetails };
      },
      onCancelled: () => {
        sink.cancelled = true;
      },
    },
  };
}

const streamBase = {
  url: 'https://echo.example.com',
  dial: { ip: '127.0.0.1', port: 443, family: 4 as const },
  service: SERVICE,
  protoContent: ECHO_PROTO,
  metadata: {} as Record<string, string>,
  message: {} as unknown,
};

describe('runConnectStream', () => {
  it('server-streaming: iterates messages, captures headers + trailers, closes OK', async () => {
    const { sink, handlers } = makeSink();
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* (
        req: { message: string; count: number },
        ctx: {
          responseHeader: Headers;
          responseTrailer: Headers;
        }
      ) {
        ctx.responseHeader.set('x-h', '1');
        ctx.responseTrailer.set('x-t', '2');
        for (let i = 0; i < req.count; i++) yield { message: `echo: ${req.message}`, index: i };
      },
    });

    runConnectStream(
      {
        ...streamBase,
        method: 'ServerStreamingEcho',
        message: { message: 'hi', count: 2 },
        transport,
      },
      handlers
    );
    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.messages).toEqual([
      { message: 'echo: hi', index: 0 },
      { message: 'echo: hi', index: 1 },
    ]);
    expect(sink.headers['x-h']).toBe('1');
    expect(sink.trailers['x-t']).toBe('2');
    expect(sink.closed).toEqual({ code: 0, details: 'OK' });
  });

  it('client-streaming: writes are summarised into the single response', async () => {
    const { sink, handlers } = makeSink();
    const transport = echoStreamTransport({
      clientStreamingEcho: async (reqs: AsyncIterable<{ message: string }>) => {
        const parts: string[] = [];
        for await (const r of reqs) parts.push(r.message);
        return { messageCount: parts.length, concatenated: parts.join('|') };
      },
    });

    const controls = runConnectStream(
      { ...streamBase, method: 'ClientStreamingEcho', transport },
      handlers
    );
    controls.write({ message: 'a' });
    controls.write({ message: 'b' });
    controls.write({ message: 'c' });
    controls.end();

    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.messages).toEqual([{ messageCount: 3, concatenated: 'a|b|c' }]);
    expect(sink.closed?.code).toBe(0);
  });

  it('bidi: each write gets an echo back, closes OK on end', async () => {
    const { sink, handlers } = makeSink();
    const transport = echoStreamTransport({
      bidirectionalEcho: async function* (reqs: AsyncIterable<{ message: string }>) {
        let i = 0;
        for await (const r of reqs) yield { message: `echo: ${r.message}`, index: i++ };
      },
    });

    const controls = runConnectStream(
      { ...streamBase, method: 'BidirectionalEcho', transport },
      handlers
    );
    controls.write({ message: 'x' });
    controls.write({ message: 'y' });
    await vi.waitFor(() => {
      if (sink.messages.length < 2) throw new Error('pending');
    });
    controls.end();
    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.messages).toEqual([
      { message: 'echo: x', index: 0 },
      { message: 'echo: y', index: 1 },
    ]);
    expect(sink.closed?.code).toBe(0);
  });

  it('maps a server error to a non-OK close (not a cancel)', async () => {
    const { sink, handlers } = makeSink();
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* () {
        throw new ConnectError('boom', Code.FailedPrecondition);
      },
    });
    runConnectStream(
      {
        ...streamBase,
        method: 'ServerStreamingEcho',
        message: { message: 'x', count: 1 },
        transport,
      },
      handlers
    );
    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.closed?.code).toBe(Code.FailedPrecondition); // 9
    expect(sink.cancelled).toBe(false);
  });

  it('passes decoded status details to onClose on a stream error (#883)', async () => {
    const { sink, handlers } = makeSink();
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* () {
        yield { message: 'one', index: 0 };
        throw richError();
      },
    });
    runConnectStream(
      { ...streamBase, method: 'ServerStreamingEcho', message: { message: 'x' }, transport },
      handlers
    );
    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.closed?.code).toBe(Code.InvalidArgument);
    expect(sink.closed?.statusDetails).toEqual(EXPECTED_DETAILS);
  });

  it('cancel(): fires onCancelled and no terminal close', async () => {
    const { sink, handlers } = makeSink();
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* (_req: unknown, ctx: { signal: AbortSignal }) {
        yield { message: 'first', index: 0 };
        await new Promise<void>((res) => {
          if (ctx.signal.aborted) res();
          else ctx.signal.addEventListener('abort', () => res());
        });
      },
    });
    const controls = runConnectStream(
      {
        ...streamBase,
        method: 'ServerStreamingEcho',
        message: { message: 'x', count: 1 },
        transport,
      },
      handlers
    );
    await vi.waitFor(() => {
      if (sink.messages.length < 1) throw new Error('pending');
    });
    controls.cancel();
    await vi.waitFor(() => {
      if (!sink.cancelled) throw new Error('pending');
    });
    expect(sink.cancelled).toBe(true);
    expect(sink.closed).toBeNull();
  });

  it('throws for a unary method (wrong entry point)', () => {
    expect(() =>
      runConnectStream(
        { ...streamBase, method: 'UnaryEcho', transport: echoStreamTransport({}) },
        makeSink().handlers
      )
    ).toThrow(/unary/i);
  });
});

describe('executeConnectServerStreamCollect', () => {
  it('collects all server-streamed messages and returns OK', async () => {
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* (req: { message: string; count: number }) {
        for (let i = 0; i < req.count; i++) yield { message: `echo: ${req.message}`, index: i };
      },
    });
    const r = await executeConnectServerStreamCollect({
      ...streamBase,
      method: 'ServerStreamingEcho',
      message: { message: 'hi', count: 3 },
      transport,
    });
    expect(r.status).toBe(0);
    expect(r.messages).toEqual([
      { message: 'echo: hi', index: 0 },
      { message: 'echo: hi', index: 1 },
      { message: 'echo: hi', index: 2 },
    ]);
  });

  it('maps a server error to a non-OK status, keeping collected messages', async () => {
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* () {
        yield { message: 'one', index: 0 };
        throw new ConnectError('boom', Code.Unavailable);
      },
    });
    const r = await executeConnectServerStreamCollect({
      ...streamBase,
      method: 'ServerStreamingEcho',
      message: { message: 'x', count: 1 },
      transport,
    });
    expect(r.status).toBe(Code.Unavailable); // 14
    expect(r.messages).toEqual([{ message: 'one', index: 0 }]);
    expect(r.error).toBe('boom');
  });

  it('keeps decoded status details on a collected stream error (#883)', async () => {
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* () {
        yield* [];
        throw richError(Code.FailedPrecondition);
      },
    });
    const r = await executeConnectServerStreamCollect({
      ...streamBase,
      method: 'ServerStreamingEcho',
      message: { message: 'x' },
      transport,
    });
    expect(r.status).toBe(Code.FailedPrecondition);
    expect(r.statusDetails).toEqual(EXPECTED_DETAILS);
  });

  it('an external abort signal cancels the collect → CANCELLED (1)', async () => {
    const controller = new AbortController();
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* (_req: unknown, ctx: { signal: AbortSignal }) {
        yield { message: 'first', index: 0 };
        await new Promise<void>((res) => {
          if (ctx.signal.aborted) res();
          else ctx.signal.addEventListener('abort', () => res());
        });
      },
    });
    const pending = executeConnectServerStreamCollect({
      ...streamBase,
      method: 'ServerStreamingEcho',
      message: { message: 'x', count: 1 },
      transport,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 10);
    const r = await pending;
    expect(r.status).toBe(Code.Canceled);
    expect(r.statusText).toBe('CANCELLED');
  });
});

// --- reflection ------------------------------------------------------------

function reflectionTransport(
  serverReflectionInfo: (
    reqs: AsyncIterable<Record<string, unknown>>
  ) => AsyncGenerator<Record<string, unknown>>
): Transport {
  const service = registryFromProtoText(reflectionProto('v1')).getService(
    'grpc.reflection.v1.ServerReflection'
  )!;
  return createRouterTransport((router) => {
    router.service(service, { serverReflectionInfo } as never);
  });
}

const reflBase = {
  url: 'grpc://localhost:50051',
  dial: { ip: '127.0.0.1', port: 50051, family: 4 as const },
  version: 'v1' as const,
  timeoutMs: 5000,
};

describe('executeConnectReflection', () => {
  it('returns base64 file descriptors for a symbol query', async () => {
    const transport = reflectionTransport(async function* (reqs) {
      for await (const _req of reqs) {
        yield {
          messageResponse: {
            case: 'fileDescriptorResponse',
            value: { fileDescriptorProto: [new Uint8Array([1, 2, 3])] },
          },
        };
      }
    });
    const r = await executeConnectReflection({
      ...reflBase,
      request: { fileContainingSymbol: 'echo.v1.EchoService' },
      transport,
    });
    expect(r.fileDescriptorResponse?.fileDescriptorProto).toEqual(['AQID']); // base64 of 0x01 0x02 0x03
  });

  it('returns the service list for a listServices query', async () => {
    const transport = reflectionTransport(async function* (reqs) {
      for await (const _req of reqs) {
        yield {
          messageResponse: {
            case: 'listServicesResponse',
            value: { service: [{ name: 'echo.v1.EchoService' }] },
          },
        };
      }
    });
    const r = await executeConnectReflection({
      ...reflBase,
      request: { listServices: '*' },
      transport,
    });
    expect(r.listServicesResponse?.service).toEqual([{ name: 'echo.v1.EchoService' }]);
  });

  it('surfaces a reflection error response', async () => {
    const transport = reflectionTransport(async function* (reqs) {
      for await (const _req of reqs) {
        yield {
          messageResponse: {
            case: 'errorResponse',
            value: { errorCode: 5, errorMessage: 'not found' },
          },
        };
      }
    });
    const r = await executeConnectReflection({
      ...reflBase,
      request: { fileContainingSymbol: 'nope' },
      transport,
    });
    expect(r.errorResponse).toEqual({ errorCode: 5, errorMessage: 'not found' });
  });

  it('sends request metadata as call headers (#887)', async () => {
    let seenAuth: string | null = null;
    const service = registryFromProtoText(reflectionProto('v1')).getService(
      'grpc.reflection.v1.ServerReflection'
    )!;
    const transport = createRouterTransport((router) => {
      router.service(service, {
        async *serverReflectionInfo(reqs: AsyncIterable<unknown>, ctx: { requestHeader: Headers }) {
          seenAuth = ctx.requestHeader.get('authorization');
          for await (const _req of reqs) {
            yield {
              messageResponse: { case: 'listServicesResponse', value: { service: [] } },
            };
          }
        },
      } as never);
    });
    await executeConnectReflection({
      ...reflBase,
      request: { listServices: '' },
      metadata: { authorization: 'Bearer t' },
      transport,
    });
    expect(seenAuth).toBe('Bearer t');
  });
});

// --- Connect-protocol fallback ----------------------------------------------

describe('isProtocolRejectionError', () => {
  it('matches the HTTP-status rejection thrown by connect protocol validation', () => {
    expect(isProtocolRejectionError(new ConnectError('HTTP 403', Code.PermissionDenied))).toBe(
      true
    );
  });

  it.each([400, 403, 404, 405, 406, 415, 426, 501, 505])(
    'treats HTTP %i as "refused, not run" (safe to retry over Connect)',
    (status) => {
      expect(isProtocolRejectionError(new ConnectError(`HTTP ${status}`, Code.Unknown))).toBe(true);
    }
  );

  // Transient or possibly-processed responses must not be replayed over another
  // protocol (duplicate side effects) nor memoise the origin as Connect-only.
  it.each([408, 429, 500, 502, 503, 504])('does NOT treat HTTP %i as a protocol rejection', (s) => {
    expect(isProtocolRejectionError(new ConnectError(`HTTP ${s}`, Code.Unavailable))).toBe(false);
  });

  it('matches the unsupported-content-type rejection', () => {
    expect(
      isProtocolRejectionError(new ConnectError('unsupported content type text/html', Code.Unknown))
    ).toBe(true);
  });

  it('does NOT match a genuine gRPC status from server trailers', () => {
    expect(isProtocolRejectionError(new ConnectError('access denied', Code.PermissionDenied))).toBe(
      false
    );
  });

  it('does NOT match non-ConnectError or embedded mentions of HTTP statuses', () => {
    expect(isProtocolRejectionError(new Error('HTTP 403'))).toBe(false);
    expect(
      isProtocolRejectionError(new ConnectError('server said HTTP 403 today', Code.Unknown))
    ).toBe(false);
  });
});

function rejectingUnaryTransport(): Transport {
  return echoTransport(() => {
    throw new ConnectError('HTTP 403', Code.PermissionDenied);
  });
}

describe('Connect fallback: unary', () => {
  it('retries over the fallback transport on an HTTP-level rejection', async () => {
    const fallbackTransport = echoTransport((req) => ({
      message: `connect: ${req.message}`,
      index: 0,
    }));
    const r = await executeConnectUnary({
      ...baseArgs,
      transport: rejectingUnaryTransport(),
      fallbackTransport,
    });
    expect(r.status).toBe(0);
    expect(r.message).toEqual({ message: 'connect: hi', index: 0 });
  });

  it('builds metadata afresh for the fallback attempt (no replayed WSSE nonce, #1098)', async () => {
    const sent: (string | null)[] = [];
    const record = (fail: boolean) =>
      echoTransport((_req, ctx) => {
        sent.push(ctx.requestHeader.get('x-wsse'));
        if (fail) throw new ConnectError('HTTP 415', Code.Internal);
        return { message: 'ok', index: 0 };
      });
    let n = 0;
    const r = await executeConnectUnary({
      ...baseArgs,
      transport: record(true),
      fallbackTransport: record(false),
      metadata: () => ({ 'x-wsse': `token-${++n}` }),
    });
    expect(r.status).toBe(0);
    expect(sent).toEqual(['token-1', 'token-2']);
  });

  it('does NOT retry a genuine PERMISSION_DENIED status', async () => {
    let fallbackCalled = false;
    const fallbackTransport = echoTransport(() => {
      fallbackCalled = true;
      return { message: 'should not happen', index: 0 };
    });
    const r = await executeConnectUnary({
      ...baseArgs,
      transport: echoTransport(() => {
        throw new ConnectError('access denied', Code.PermissionDenied);
      }),
      fallbackTransport,
    });
    expect(r.status).toBe(Code.PermissionDenied);
    expect(r.error).toBe('access denied');
    expect(fallbackCalled).toBe(false);
  });

  it('combines both messages when the fallback also fails', async () => {
    const fallbackTransport = echoTransport(() => {
      throw new ConnectError('still broken', Code.Unavailable);
    });
    const r = await executeConnectUnary({
      ...baseArgs,
      transport: rejectingUnaryTransport(),
      fallbackTransport,
    });
    expect(r.status).toBe(Code.Unavailable);
    expect(r.error).toBe(
      'Server rejected native gRPC (HTTP 403); Connect protocol fallback also failed: still broken'
    );
  });
});

describe('Connect fallback: reflection', () => {
  function rejectingReflectionTransport(): Transport {
    return reflectionTransport(async function* () {
      throw new ConnectError('HTTP 403', Code.PermissionDenied);
    });
  }

  it('retries with a fresh request stream and returns the fallback response', async () => {
    const fallbackTransport = reflectionTransport(async function* (reqs) {
      for await (const _req of reqs) {
        yield {
          messageResponse: {
            case: 'listServicesResponse',
            value: { service: [{ name: 'echo.v1.EchoService' }] },
          },
        };
      }
    });
    const r = await executeConnectReflection({
      ...reflBase,
      request: { listServices: '*' },
      transport: rejectingReflectionTransport(),
      fallbackTransport,
    });
    expect(r.listServicesResponse?.service).toEqual([{ name: 'echo.v1.EchoService' }]);
  });

  it('throws the combined message when both attempts fail', async () => {
    const fallbackTransport = reflectionTransport(async function* () {
      throw new ConnectError('connect refused too', Code.Unimplemented);
    });
    await expect(
      executeConnectReflection({
        ...reflBase,
        request: { listServices: '*' },
        transport: rejectingReflectionTransport(),
        fallbackTransport,
      })
    ).rejects.toThrow(
      'Server rejected native gRPC (HTTP 403); Connect protocol fallback also failed: connect refused too'
    );
  });
});

describe('Connect fallback: streams', () => {
  it('server-streaming: retries and delivers the fallback stream', async () => {
    const { sink, handlers } = makeSink();
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* () {
        throw new ConnectError('HTTP 403', Code.PermissionDenied);
      },
    });
    const fallbackTransport = echoStreamTransport({
      serverStreamingEcho: async function* (req: { message: string; count: number }) {
        for (let i = 0; i < req.count; i++) yield { message: `connect: ${req.message}`, index: i };
      },
    });
    runConnectStream(
      {
        ...streamBase,
        method: 'ServerStreamingEcho',
        message: { message: 'hi', count: 2 },
        transport,
        fallbackTransport,
      },
      handlers
    );
    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.messages).toEqual([
      { message: 'connect: hi', index: 0 },
      { message: 'connect: hi', index: 1 },
    ]);
    expect(sink.closed).toEqual({ code: 0, details: 'OK' });
    expect(sink.cancelled).toBe(false);
  });

  it('client-streaming: replays writes made before the rejection', async () => {
    const { sink, handlers } = makeSink();
    const transport = echoStreamTransport({
      clientStreamingEcho: async (reqs: AsyncIterable<{ message: string }>) => {
        // Consume everything the renderer wrote, then reject at the protocol level.
        for await (const _r of reqs) {
          /* drain */
        }
        throw new ConnectError('HTTP 403', Code.PermissionDenied);
      },
    });
    const fallbackTransport = echoStreamTransport({
      clientStreamingEcho: async (reqs: AsyncIterable<{ message: string }>) => {
        const parts: string[] = [];
        for await (const r of reqs) parts.push(r.message);
        return { messageCount: parts.length, concatenated: parts.join('|') };
      },
    });
    const controls = runConnectStream(
      { ...streamBase, method: 'ClientStreamingEcho', transport, fallbackTransport },
      handlers
    );
    controls.write({ message: 'a' });
    controls.write({ message: 'b' });
    controls.end();
    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.messages).toEqual([{ messageCount: 2, concatenated: 'a|b' }]);
    expect(sink.closed?.code).toBe(0);
  });

  it('does NOT retry once an inbound message was delivered', async () => {
    const { sink, handlers } = makeSink();
    let fallbackCalled = false;
    const transport = echoStreamTransport({
      serverStreamingEcho: async function* () {
        yield { message: 'first', index: 0 };
        throw new ConnectError('HTTP 403', Code.PermissionDenied);
      },
    });
    const fallbackTransport = echoStreamTransport({
      serverStreamingEcho: async function* () {
        fallbackCalled = true;
        yield { message: 'nope', index: 0 };
      },
    });
    runConnectStream(
      {
        ...streamBase,
        method: 'ServerStreamingEcho',
        message: { message: 'x', count: 1 },
        transport,
        fallbackTransport,
      },
      handlers
    );
    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.messages).toEqual([{ message: 'first', index: 0 }]);
    expect(sink.closed?.code).toBe(Code.PermissionDenied);
    expect(fallbackCalled).toBe(false);
  });
});

// Strict unknown-field rejection (#944) must reach a server stream as
// INVALID_ARGUMENT, as on the unary path and the other backends — not as a
// setup failure (UNKNOWN).
describe('request encoding failures', () => {
  const neverCalled = vi.fn();
  const strictStream = () =>
    echoStreamTransport({
      serverStreamingEcho: async function* () {
        neverCalled();
        yield { message: 'x', index: 0 };
      },
    });

  it('server-streaming: an unknown field closes INVALID_ARGUMENT instead of throwing', async () => {
    const { sink, handlers } = makeSink();
    expect(() =>
      runConnectStream(
        {
          ...streamBase,
          method: 'ServerStreamingEcho',
          message: { nmae: 'typo' },
          transport: strictStream(),
        },
        handlers
      )
    ).not.toThrow();
    // Settled asynchronously, so the caller can register the call first.
    expect(sink.closed).toBeNull();
    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.closed?.code).toBe(Code.InvalidArgument);
    expect(sink.closed?.details).toMatch(/Unknown field\(s\).*nmae/);
    expect(neverCalled).not.toHaveBeenCalled();
  });

  it('server-streaming: a mistyped value closes INVALID_ARGUMENT', async () => {
    const { sink, handlers } = makeSink();
    runConnectStream(
      {
        ...streamBase,
        method: 'ServerStreamingEcho',
        message: { count: 'many' },
        transport: strictStream(),
      },
      handlers
    );
    await vi.waitFor(() => {
      if (!sink.closed) throw new Error('pending');
    });
    expect(sink.closed?.code).toBe(Code.InvalidArgument);
  });

  it('collected server stream: an unknown field is INVALID_ARGUMENT', async () => {
    const r = await executeConnectServerStreamCollect({
      ...streamBase,
      method: 'ServerStreamingEcho',
      message: { nmae: 'typo' },
      transport: strictStream(),
    });
    expect(r.status).toBe(Code.InvalidArgument);
    expect(r.statusText).toBe('INVALID_ARGUMENT');
  });

  it('unary: a mistyped value is INVALID_ARGUMENT, like an unknown field', async () => {
    const transport = echoTransport(() => ({ message: 'x', index: 0 }));
    const typed = await executeConnectUnary({ ...baseArgs, message: { count: 'many' }, transport });
    expect(typed.status).toBe(Code.InvalidArgument);
    const unknown = await executeConnectUnary({ ...baseArgs, message: { nmae: 'x' }, transport });
    expect(unknown.status).toBe(Code.InvalidArgument);
  });
});
