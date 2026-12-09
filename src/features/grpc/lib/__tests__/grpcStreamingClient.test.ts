import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Code, ConnectError, createRouterTransport, type Transport } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { registryFromProtoText } from '@shared/protocol/grpc-registry';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { AuthConfig, GrpcRequest } from '@/types';
import { GrpcStatusCode } from '@/types';
import { createInteractiveGrpcStreamForTest, startGrpcStream } from '../grpcStreamingClient';

vi.mock('@connectrpc/connect-web', async (importActual) => {
  const actual = await importActual<typeof import('@connectrpc/connect-web')>();
  return { ...actual, createConnectTransport: vi.fn(actual.createConnectTransport) };
});

const ECHO_PROTO = readFileSync(
  resolve(__dirname, '../../../../../e2e/mocks/proto/echo.proto'),
  'utf8'
);

afterEach(() => useCollectionStore.setState({ collections: [] }));

/** Put `baseRequest` inside a folder carrying `auth` so it inherits it. */
function seedInheritedAuth(auth: AuthConfig) {
  useCollectionStore.setState({
    collections: [
      {
        id: 'c',
        name: 'Shop',
        items: [
          {
            id: 'f',
            name: 'Folder',
            type: 'folder',
            auth,
            items: [{ id: 'r1', name: 'Echo', type: 'request', request: baseRequest }],
          },
        ],
      },
    ],
  } as unknown as Partial<ReturnType<typeof useCollectionStore.getState>>);
}

const baseRequest: GrpcRequest = {
  id: 'r1',
  name: 'Echo',
  type: 'grpc',
  methodType: 'server-streaming',
  url: 'https://echo.example.com',
  service: 'echo.v1.EchoService',
  method: 'ServerStreamingEcho',
  metadata: [],
  message: '{"message":"hi","count":3}',
  auth: { type: 'none' },
};

type SsHandler = (
  req: { message: string; count: number },
  ctx: { signal: AbortSignal; responseHeader: Headers; responseTrailer: Headers }
) => AsyncGenerator<{ message: string; index: number }>;

/**
 * Build an in-memory ConnectRPC transport implementing echo.v1.EchoService,
 * with a custom server-streaming handler. The other three methods are stubbed
 * (never called) so router registration succeeds.
 */
function echoTransport(serverStreamingEcho: SsHandler): Transport {
  const service = registryFromProtoText(ECHO_PROTO).getService('echo.v1.EchoService')!;
  const notImpl = async () => {
    throw new ConnectError('unimplemented', Code.Unimplemented);
  };
  const impl = {
    unaryEcho: notImpl,
    clientStreamingEcho: notImpl,
    bidirectionalEcho: notImpl,
    serverStreamingEcho,
  };
  return createRouterTransport((router) => {
    router.service(service, impl as never);
  });
}

describe('startGrpcStream — validation', () => {
  it('throws for client-streaming in web mode with desktop-only message', async () => {
    await expect(
      startGrpcStream({
        request: { ...baseRequest, methodType: 'client-streaming' },
        resolveVariables: (s) => s,
      })
    ).rejects.toThrow(/desktop app only/);
  });

  it('throws for bidirectional-streaming in web mode with desktop-only message', async () => {
    await expect(
      startGrpcStream({
        request: { ...baseRequest, methodType: 'bidirectional-streaming' },
        resolveVariables: (s) => s,
      })
    ).rejects.toThrow(/desktop app only/);
  });

  it('throws on invalid JSON in message', async () => {
    await expect(
      startGrpcStream({
        request: { ...baseRequest, message: '{not json}' },
        resolveVariables: (s) => s,
        protoContent: ECHO_PROTO,
      })
    ).rejects.toThrow(/Invalid JSON/);
  });

  // #900: sign-at-wire auth must not silently open an unauthenticated stream.
  it('blocks a stream whose auth type gRPC cannot apply', async () => {
    await expect(
      startGrpcStream({
        request: {
          ...baseRequest,
          auth: {
            type: 'aws-signature',
            awsSignature: { accessKey: 'AK', secretKey: 'SK', region: 'us-east-1', service: 'x' },
          },
        },
        resolveVariables: (s) => s,
        protoContent: ECHO_PROTO,
      })
    ).rejects.toThrow(/not supported for gRPC/);
  });

  // Streams resolve inherited folder/collection auth like unary sends do, so an
  // inherited unsupported type is blocked too rather than sent unauthenticated.
  it('blocks a stream whose inherited auth type gRPC cannot apply', async () => {
    seedInheritedAuth({
      type: 'aws-signature',
      awsSignature: { accessKey: 'AK', secretKey: 'SK', region: 'us-east-1', service: 'x' },
    });
    await expect(
      startGrpcStream({
        request: baseRequest,
        resolveVariables: (s) => s,
        protoContent: ECHO_PROTO,
      })
    ).rejects.toThrow(/not supported for gRPC/);
  });

  it('rejects an invalid URL before opening the stream', async () => {
    await expect(
      startGrpcStream({
        request: { ...baseRequest, url: 'notaurl' },
        resolveVariables: (s) => s,
      })
    ).rejects.toThrow();
  });

  describe('browser target policy (web Connect is a direct browser connection)', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      useSettingsStore.setState((s) => ({
        settings: { ...s.settings, allowPrivateIPs: false },
      }));
    });
    const okTransport = () =>
      echoTransport(async function* () {
        yield { message: 'never', index: 0 };
      });

    it('refuses a loopback / private target like the other browser-direct sockets', async () => {
      vi.stubEnv('DEV', false);
      for (const url of ['https://127.0.0.1:8443', 'https://10.0.0.5', 'https://localhost']) {
        await expect(
          startGrpcStream({
            request: { ...baseRequest, url },
            resolveVariables: (s) => s,
            protoContent: ECHO_PROTO,
            transport: okTransport(),
          })
        ).rejects.toThrow(/Connection refused/);
      }
    });

    it('refuses cloud-metadata hosts even with private IPs allowed', async () => {
      useSettingsStore.setState((s) => ({ settings: { ...s.settings, allowPrivateIPs: true } }));
      await expect(
        startGrpcStream({
          request: { ...baseRequest, url: 'https://169.254.169.254' },
          resolveVariables: (s) => s,
          protoContent: ECHO_PROTO,
          transport: okTransport(),
        })
      ).rejects.toThrow(/Connection refused/);
    });

    it('explains that a production web build cannot reach http:// directly', async () => {
      vi.stubEnv('DEV', false);
      await expect(
        startGrpcStream({
          request: { ...baseRequest, url: 'http://echo.example.com' },
          resolveVariables: (s) => s,
          protoContent: ECHO_PROTO,
          transport: okTransport(),
        })
      ).rejects.toThrow(/https:\/\//);
    });
  });

  it('requires a schema (descriptors or proto) for the web path', async () => {
    await expect(
      startGrpcStream({ request: baseRequest, resolveVariables: (s) => s })
    ).rejects.toThrow(/needs a schema/);
  });
});

describe('startGrpcStream — web server-streaming via ConnectRPC', () => {
  it('builds the Connect transport base URL without the query/fragment', async () => {
    const transportFactory = vi.mocked(createConnectTransport);
    transportFactory.mockImplementationOnce(() =>
      echoTransport(async function* () {
        yield { message: 'ok', index: 0 };
      })
    );
    const handle = await startGrpcStream({
      request: { ...baseRequest, url: 'https://echo.example.com/api/?env=stg#frag' },
      resolveVariables: (s) => s,
      protoContent: ECHO_PROTO,
    });
    for await (const _ of handle.messages) {
      // drain
    }
    expect(transportFactory.mock.lastCall?.[0].baseUrl).toBe('https://echo.example.com/api');
  });

  it('iterates server-streamed messages and resolves done with OK + headers + trailers', async () => {
    const transport = echoTransport(async function* (req, ctx) {
      ctx.responseHeader.set('x-server', 'test');
      ctx.responseTrailer.set('x-trailer', 'v');
      for (let i = 0; i < req.count; i++) {
        yield { message: `echo: ${req.message}`, index: i };
      }
    });

    const handle = await startGrpcStream({
      request: baseRequest,
      resolveVariables: (s) => s,
      protoContent: ECHO_PROTO,
      transport,
    });

    const collected: unknown[] = [];
    for await (const m of handle.messages) collected.push(m);
    expect(collected).toEqual([
      { message: 'echo: hi', index: 0 },
      { message: 'echo: hi', index: 1 },
      { message: 'echo: hi', index: 2 },
    ]);

    const final = await handle.done;
    expect(final.status).toBe(GrpcStatusCode.OK);
    expect(final.headers['x-server']).toBe('test');
    expect(final.trailers['x-trailer']).toBe('v');

    expect(handle.closeSend()).toBeUndefined();
    await expect(handle.send({})).rejects.toThrow(/not supported/);
  });

  it('surfaces a non-OK gRPC status via an iterator throw and resolves done with the code', async () => {
    const transport = echoTransport(async function* () {
      throw new ConnectError('no', Code.PermissionDenied);
    });

    const handle = await startGrpcStream({
      request: baseRequest,
      resolveVariables: (s) => s,
      protoContent: ECHO_PROTO,
      transport,
    });

    let thrown: unknown;
    try {
      for await (const _ of handle.messages) void _;
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);

    const final = await handle.done; // resolves (never rejects) → no unhandled rejection
    expect(final.status).toBe(GrpcStatusCode.PERMISSION_DENIED);
    expect(final.statusMessage).toBe('no');
  });

  it('carries decoded rich error details on done (#883)', async () => {
    const transport = echoTransport(async function* () {
      const err = new ConnectError('bad', Code.InvalidArgument);
      // google.rpc.BadRequest { field_violations: [{ field: "a", description: "b" }] }
      err.details.push({
        type: 'google.rpc.BadRequest',
        value: new Uint8Array([0x0a, 0x06, 0x0a, 0x01, 0x61, 0x12, 0x01, 0x62]),
      });
      throw err;
    });
    const handle = await startGrpcStream({
      request: baseRequest,
      resolveVariables: (s) => s,
      protoContent: ECHO_PROTO,
      transport,
    });
    await expect(
      (async () => {
        for await (const _ of handle.messages) void _;
      })()
    ).rejects.toThrow('bad');
    const final = await handle.done;
    expect(final.statusDetails).toEqual([
      {
        type: 'google.rpc.BadRequest',
        value: { fieldViolations: [{ field: 'a', description: 'b' }] },
      },
    ]);
  });

  it('cancel() aborts the call and finalises with CANCELLED', async () => {
    const transport = echoTransport(async function* (_req, ctx) {
      yield { message: 'first', index: 0 };
      // Hang until the client aborts, then end cleanly.
      await new Promise<void>((res) => {
        if (ctx.signal.aborted) res();
        else ctx.signal.addEventListener('abort', () => res());
      });
    });

    const handle = await startGrpcStream({
      request: baseRequest,
      resolveVariables: (s) => s,
      protoContent: ECHO_PROTO,
      transport,
    });

    const iter = handle.messages[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.value).toEqual({ message: 'first', index: 0 });

    handle.cancel();
    const final = await handle.done;
    expect(final.status).toBe(GrpcStatusCode.CANCELLED);
  });
});

describe('startGrpcStream — web server-streaming deadlines (GRPC-3)', () => {
  const slowTransport = () =>
    echoTransport(async function* () {
      await new Promise((res) => setTimeout(res, 80));
      yield { message: 'late', index: 0 };
    });

  it('runs with no deadline when timeoutMs is 0', async () => {
    const handle = await startGrpcStream({
      request: baseRequest,
      resolveVariables: (s) => s,
      protoContent: ECHO_PROTO,
      transport: slowTransport(),
      timeoutMs: 0,
    });
    const collected: unknown[] = [];
    for await (const m of handle.messages) collected.push(m);
    expect(collected).toEqual([{ message: 'late', index: 0 }]);
    expect((await handle.done).status).toBe(GrpcStatusCode.OK);
  });

  it.each([
    [0, undefined],
    [undefined, 30_000],
    [5_000, 5_000],
  ])('passes call timeoutMs %s to connect-es as %s', async (input, expected) => {
    const inner = slowTransport();
    let seen: number | undefined | 'unset' = 'unset';
    const transport = {
      unary: inner.unary.bind(inner),
      stream: (...a: Parameters<typeof inner.stream>) => {
        seen = a[2];
        return inner.stream(...a);
      },
    } as typeof inner;
    const handle = await startGrpcStream({
      request: baseRequest,
      resolveVariables: (s) => s,
      protoContent: ECHO_PROTO,
      transport,
      ...(input !== undefined ? { timeoutMs: input } : {}),
    });
    for await (const m of handle.messages) void m;
    expect(seen).toBe(expected);
  });

  it('still enforces a finite deadline', async () => {
    const handle = await startGrpcStream({
      request: baseRequest,
      resolveVariables: (s) => s,
      protoContent: ECHO_PROTO,
      transport: slowTransport(),
      timeoutMs: 10,
    });
    await expect(
      (async () => {
        for await (const _ of handle.messages) void _;
      })()
    ).rejects.toThrow();
    expect((await handle.done).status).toBe(GrpcStatusCode.DEADLINE_EXCEEDED);
  });
});

describe('createInteractiveGrpcStreamForTest', () => {
  it('supports client-streaming send and close through an injected transport', async () => {
    const writes: unknown[] = [];
    const ends: string[] = [];
    const handle = createInteractiveGrpcStreamForTest({
      methodType: 'client-streaming',
      onSend: (msg) => writes.push(msg),
      onEnd: () => ends.push('end'),
    });

    await handle.send({ id: 1 });
    await handle.send({ id: 2 });
    handle.closeSend();

    expect(writes).toEqual([{ id: 1 }, { id: 2 }]);
    expect(ends).toEqual(['end']);
  });

  it('yields inbound messages for bidi-streaming and resolves done', async () => {
    const handle = createInteractiveGrpcStreamForTest<unknown, { seq: number }>({
      methodType: 'bidirectional-streaming',
      inboundMessages: [{ seq: 1 }, { seq: 2 }],
    });

    handle.closeSend();

    const collected: { seq: number }[] = [];
    for await (const msg of handle.messages) collected.push(msg);

    expect(collected).toEqual([{ seq: 1 }, { seq: 2 }]);
    const final = await handle.done;
    expect(final.status).toBe(GrpcStatusCode.OK);
  });

  it('cancel() resolves done with CANCELLED status', async () => {
    const handle = createInteractiveGrpcStreamForTest({ methodType: 'client-streaming' });
    handle.cancel();
    const final = await handle.done;
    expect(final.status).toBe(GrpcStatusCode.CANCELLED);
  });
});

describe('startGrpcStream — Electron interactive (IPC) path', () => {
  type Listener = (...a: unknown[]) => void;

  function installElectronMock() {
    const listeners = new Map<string, Listener>();
    const grpc = {
      startStream: vi.fn(),
      sendMessage: vi.fn(),
      endStream: vi.fn(),
      cancelStream: vi.fn(),
      on: vi.fn((channel: string, cb: Listener) => listeners.set(channel, cb)),
      removeListener: vi.fn((channel: string, cb: Listener) => {
        if (listeners.get(channel) === cb) listeners.delete(channel);
      }),
    };
    Object.defineProperty(window, 'electron', {
      value: { isElectron: true, grpc },
      writable: true,
      configurable: true,
    });
    const streamId = () => (grpc.startStream.mock.calls.at(-1)?.[0] as { id: string }).id;
    const emit = (suffix: string, payload: unknown) =>
      listeners.get(`grpc:${suffix}:${streamId()}`)?.(payload);
    return { grpc, emit, streamId };
  }

  function uninstallElectronMock() {
    Object.defineProperty(window, 'electron', {
      value: undefined,
      writable: true,
      configurable: true,
    });
  }

  const proto = 'syntax = "proto3";\nservice Foo {}';

  it('routes server-streaming through IPC, iterates data, resolves done with status + headers + trailers, and removes listeners', async () => {
    const { grpc, emit } = installElectronMock();
    try {
      const handle = await startGrpcStream({
        request: baseRequest,
        resolveVariables: (s) => s,
        protoContent: proto,
        protoFileName: 'f.proto',
        timeoutMs: 12345,
      });

      expect(grpc.startStream).toHaveBeenCalledWith(
        expect.objectContaining({ methodType: 'server-streaming', timeoutMs: 12345 })
      );
      expect(grpc.on).toHaveBeenCalledTimes(3);

      const collected: unknown[] = [];
      const iter = (async () => {
        for await (const m of handle.messages) collected.push(m);
      })();

      emit('data', { n: 1 });
      emit('data', { n: 2 });
      emit('status', {
        status: 0,
        details: 'OK',
        headers: { 'x-h': '1' },
        trailers: { 'x-t': '2' },
      });

      await iter;
      expect(collected).toEqual([{ n: 1 }, { n: 2 }]);

      const final = await handle.done;
      expect(final.status).toBe(GrpcStatusCode.OK);
      expect(final.headers['x-h']).toBe('1');
      expect(final.trailers['x-t']).toBe('2');

      expect(grpc.removeListener).toHaveBeenCalledTimes(3);
    } finally {
      uninstallElectronMock();
    }
  });

  it('applies inherited folder auth to the IPC stream metadata', async () => {
    seedInheritedAuth({ type: 'bearer', bearer: { token: 'inherited-tok' } } as AuthConfig);
    const { grpc } = installElectronMock();
    try {
      const handle = await startGrpcStream({
        request: baseRequest,
        resolveVariables: (s) => s,
        protoContent: proto,
        protoFileName: 'f.proto',
      });
      expect(grpc.startStream).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ authorization: 'Bearer inherited-tok' }),
        })
      );
      handle.cancel();
    } finally {
      uninstallElectronMock();
    }
  });

  it('surfaces a non-OK trailing status via the error channel without rejecting done', async () => {
    const { emit } = installElectronMock();
    try {
      const handle = await startGrpcStream({
        request: { ...baseRequest, methodType: 'bidirectional-streaming' },
        resolveVariables: (s) => s,
        protoContent: proto,
        protoFileName: 'f.proto',
      });

      let thrown: unknown;
      const iter = (async () => {
        try {
          for await (const _m of handle.messages) void _m;
        } catch (e) {
          thrown = e;
        }
      })();

      const statusDetails = [{ type: 'google.rpc.ErrorInfo', value: { reason: 'R' } }];
      emit('error', {
        status: 9,
        details: 'failed precondition',
        trailers: { 'x-t': 'z' },
        statusDetails,
      });
      await iter;

      expect(thrown).toBeInstanceOf(Error);
      const final = await handle.done;
      expect(final.status).toBe(9);
      expect(final.trailers['x-t']).toBe('z');
      expect(final.statusDetails).toEqual(statusDetails);
    } finally {
      uninstallElectronMock();
    }
  });

  it('send / closeSend / cancel delegate to the IPC bridge', async () => {
    const { grpc, streamId } = installElectronMock();
    try {
      const handle = await startGrpcStream({
        request: { ...baseRequest, methodType: 'client-streaming' },
        resolveVariables: (s) => s,
        protoContent: proto,
        protoFileName: 'f.proto',
      });

      await handle.send({ chunk: 1 });
      expect(grpc.sendMessage).toHaveBeenCalledWith(streamId(), { chunk: 1 });

      handle.closeSend();
      expect(grpc.endStream).toHaveBeenCalledWith(streamId());

      handle.cancel();
      expect(grpc.cancelStream).toHaveBeenCalledWith(streamId());
    } finally {
      uninstallElectronMock();
    }
  });

  it('gives each stream on the same request its own IPC stream id', async () => {
    const { grpc } = installElectronMock();
    try {
      const args = {
        request: baseRequest,
        resolveVariables: (s: string) => s,
        protoContent: proto,
        protoFileName: 'f.proto',
      };
      const a = await startGrpcStream(args);
      const b = await startGrpcStream(args);
      const ids = grpc.startStream.mock.calls.map((c) => (c[0] as { id: string }).id);
      expect(ids).toHaveLength(2);
      expect(ids[0]).not.toBe(ids[1]);
      expect(ids).not.toContain(baseRequest.id);
      a.cancel();
      b.cancel();
    } finally {
      uninstallElectronMock();
    }
  });
});
