// @vitest-environment node
import { Code, ConnectError, createClient } from '@connectrpc/connect';
import { universalClientResponseFromFetch } from '@connectrpc/connect/protocol';
import { createTransport } from '@connectrpc/connect/protocol-grpc-web';
import { describe, expect, it } from 'vitest';
import { FAIL_TRIGGERS, slowMessage } from '../../e2e/mocks/echoTriggers';
import { EchoService } from '../../e2e/mocks/proto/gen/echo_pb';
import { ServerReflection } from '../../e2e/mocks/proto/gen/grpc/reflection/v1/reflection_pb';
import app from '../index';

const CONNECT_HEADERS = {
  'content-type': 'application/json',
  'connect-protocol-version': '1',
};

describe('connectEcho handler', () => {
  it('UnaryEcho returns echoed message', async () => {
    const res = await app.request('http://localhost/echo.v1.EchoService/UnaryEcho', {
      method: 'POST',
      headers: CONNECT_HEADERS,
      body: JSON.stringify({ message: 'hello', count: 0 }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { message: string; index?: number };
    expect(data.message).toBe('echo: hello');
    // proto3 JSON omits default (zero) values — index 0 is not emitted
    expect(data.index ?? 0).toBe(0);
  });

  it('UnaryEcho with empty message echoes correctly', async () => {
    const res = await app.request('http://localhost/echo.v1.EchoService/UnaryEcho', {
      method: 'POST',
      headers: CONNECT_HEADERS,
      body: JSON.stringify({ message: '', count: 0 }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { message: string; index: number };
    expect(data.message).toBe('echo: ');
  });

  it('ServerStreamingEcho returns streaming response', async () => {
    // Server-streaming over Connect protocol requires application/connect+json
    const res = await app.request('http://localhost/echo.v1.EchoService/ServerStreamingEcho', {
      method: 'POST',
      headers: { 'content-type': 'application/connect+json' },
      body: JSON.stringify({ message: 'hi', count: 3 }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('connect+json');
    await res.body?.cancel();
  });

  it('non-matching path falls through to HTTP echo handler', async () => {
    const res = await app.request('http://localhost/not/a/grpc/path', {
      method: 'POST',
      headers: CONNECT_HEADERS,
      body: JSON.stringify({ message: 'hello' }),
    });
    expect(res.status).toBe(200);
    // HTTP echo returns the echo shape, not a Connect response
    const data = (await res.json()) as { echo: boolean };
    expect(data.echo).toBe(true);
  });

  it('answers an unknown method of the service with a Connect error, not the HTTP echo', async () => {
    const res = await app.request('http://localhost/echo.v1.EchoService/NonExistentMethod', {
      method: 'POST',
      headers: CONNECT_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      code: 'unimplemented',
      message: 'unknown method /echo.v1.EchoService/NonExistentMethod',
    });
  });
});

const REFLECTION_V1_PATH = '/grpc.reflection.v1.ServerReflection/ServerReflectionInfo';

// Connect streaming envelope: flags u8 + length u32be + payload.
function encodeEnvelope(flags: number, json: unknown): ArrayBuffer {
  const payload = new TextEncoder().encode(JSON.stringify(json));
  const buf = new Uint8Array(5 + payload.length);
  buf[0] = flags;
  new DataView(buf.buffer).setUint32(1, payload.length, false);
  buf.set(payload, 5);
  return buf.buffer;
}

function decodeEnvelopes(buf: Uint8Array): Array<{ flags: number; json: unknown }> {
  const frames: Array<{ flags: number; json: unknown }> = [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 0;
  while (offset + 5 <= buf.length) {
    const flags = buf[offset] as number;
    const len = view.getUint32(offset + 1, false);
    const payload = new TextDecoder().decode(buf.subarray(offset + 5, offset + 5 + len));
    frames.push({ flags, json: payload.length > 0 ? JSON.parse(payload) : null });
    offset += 5 + len;
  }
  return frames;
}

async function connectReflect(request: unknown): Promise<Array<{ flags: number; json: unknown }>> {
  const res = await app.request(`http://localhost${REFLECTION_V1_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/connect+json' },
    body: encodeEnvelope(0, request),
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('connect+json');
  return decodeEnvelopes(new Uint8Array(await res.arrayBuffer()));
}

describe('reflection JSON shim (web Worker proxy path)', () => {
  it('answers listServices as plain JSON', async () => {
    const res = await app.request(`http://localhost${REFLECTION_V1_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ listServices: '' }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      listServicesResponse: { service: Array<{ name: string }> };
    };
    expect(data.listServicesResponse.service).toEqual([{ name: 'echo.v1.EchoService' }]);
  });

  it('answers fileContainingSymbol with base64 descriptor bytes', async () => {
    const res = await app.request(`http://localhost${REFLECTION_V1_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileContainingSymbol: 'echo.v1.EchoService' }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      fileDescriptorResponse: { fileDescriptorProto: string[] };
    };
    expect(data.fileDescriptorResponse.fileDescriptorProto).toHaveLength(1);
    expect(typeof data.fileDescriptorResponse.fileDescriptorProto[0]).toBe('string');
  });
});

describe('reflection over Connect protocol (desktop fallback path)', () => {
  it('listServices returns the echo service plus an end-of-stream frame', async () => {
    const frames = await connectReflect({ listServices: '' });
    expect(frames.length).toBeGreaterThanOrEqual(2);
    const first = frames[0] as {
      flags: number;
      json: { listServicesResponse: { service: Array<{ name: string }> } };
    };
    expect(first.flags).toBe(0);
    expect(first.json.listServicesResponse.service).toEqual([{ name: 'echo.v1.EchoService' }]);
    // Connect end-of-stream frame carries flag 0x02
    expect(frames[frames.length - 1]?.flags).toBe(2);
  });

  it('fileContainingSymbol returns descriptor bytes (base64 in JSON encoding)', async () => {
    const frames = await connectReflect({ fileContainingSymbol: 'echo.v1.EchoService' });
    const first = frames[0] as {
      flags: number;
      json: { fileDescriptorResponse: { fileDescriptorProto: string[] } };
    };
    expect(first.json.fileDescriptorResponse.fileDescriptorProto).toHaveLength(1);
  });

  it('unsupported request kind returns errorResponse NOT_FOUND', async () => {
    const frames = await connectReflect({ allExtensionNumbersOfType: 'echo.v1.EchoRequest' });
    const first = frames[0] as {
      flags: number;
      json: { errorResponse: { errorCode: number } };
    };
    expect(first.json.errorResponse.errorCode).toBe(5);
  });
});

/**
 * Native gRPC reaches the Worker as gRPC-Web, converted by Cloudflare, so these
 * calls cover what a native client gets. The conversion itself is checked on the
 * deployed Worker by scripts/check-echo-grpc.mjs.
 */
describe('gRPC-Web (and native gRPC after conversion)', () => {
  // Node's Request needs `duplex` to send a stream, and connect's own
  // createFetchClient does not set it.
  function requestBody(chunks: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
    const it = chunks[Symbol.asyncIterator]();
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await it.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
    });
  }

  /** `rewritePath` sends a call to a path the generated clients have no method for. */
  function transport(rewritePath = (path: string) => path) {
    return createTransport({
      baseUrl: 'http://localhost',
      httpClient: async ({ url, method, header, body }) => {
        const target = new URL(url);
        target.pathname = rewritePath(target.pathname);
        const init = {
          method,
          headers: header,
          duplex: 'half',
          ...(body ? { body: requestBody(body) } : {}),
        };
        return universalClientResponseFromFetch(await app.request(target.href, init));
      },
      useBinaryFormat: true,
      interceptors: [],
      acceptCompression: [],
      sendCompression: null,
      compressMinBytes: 0,
      readMaxBytes: 65_536,
      writeMaxBytes: 65_536,
    });
  }
  const echo = createClient(EchoService, transport());

  async function failure(call: Promise<unknown>): Promise<ConnectError> {
    return call.then(
      () => {
        throw new Error('expected the call to fail');
      },
      (err: unknown) => ConnectError.from(err)
    );
  }

  it('answers each two-way stream message before the next one is sent', async () => {
    const firstReply = Promise.withResolvers<void>();
    async function* requests() {
      yield { message: 'a' };
      await firstReply.promise;
      yield { message: 'b' };
    }
    const replies: string[] = [];
    let trailers = new Headers();
    let headers = new Headers();
    for await (const reply of echo.bidirectionalEcho(requests(), {
      headers: { 'x-echo-tag': 'one' },
      onHeader: (h) => {
        headers = h;
      },
      onTrailer: (t) => {
        trailers = t;
      },
    })) {
      replies.push(reply.message);
      firstReply.resolve();
    }
    expect(replies).toEqual(['echo: a', 'echo: b']);
    expect(headers.get('x-echo-tag')).toBe('one');
    expect(trailers.get('x-echo-count')).toBe('2');
  });

  it('returns the status a FAIL_* message asks for', async () => {
    const err = await failure(echo.unaryEcho({ message: FAIL_TRIGGERS.NotFound }));
    expect(err.code).toBe(Code.NotFound);
  });

  it('mirrors metadata on a failed call and sends no count', async () => {
    const err = await failure(
      echo.unaryEcho({ message: FAIL_TRIGGERS.Internal }, { headers: { 'x-echo-tag': 'one' } })
    );
    expect(err.metadata.get('x-echo-tag')).toBe('one');
    expect(err.metadata.get('x-echo-count')).toBeNull();
  });

  it('ends a stream that passes the deadline with DEADLINE_EXCEEDED', async () => {
    // Sent by hand: a connect client would stop on its own timer first.
    const message = slowMessage(60, 'x');
    const payload = new Uint8Array([0x0a, message.length, ...new TextEncoder().encode(message)]);
    const res = await app.request('http://localhost/echo.v1.EchoService/ServerStreamingEcho', {
      method: 'POST',
      headers: { 'content-type': 'application/grpc-web+proto', 'grpc-timeout': '20m' },
      body: new Uint8Array([0, 0, 0, 0, payload.length, ...payload]),
    });
    expect(await res.text()).toContain('grpc-status: 4');
  });

  it('refuses native gRPC that was not converted', async () => {
    const res = await app.request('http://localhost/echo.v1.EchoService/UnaryEcho', {
      method: 'POST',
      headers: { 'content-type': 'application/grpc' },
    });
    expect(res.status).toBe(415);
  });

  it('attaches rich details to FAIL_WITH_DETAILS', async () => {
    const err = await failure(echo.unaryEcho({ message: FAIL_TRIGGERS.WithDetails }));
    expect(err.code).toBe(Code.FailedPrecondition);
    expect(err.details).toMatchObject([{ type: 'echo.v1.EchoReply' }]);
  });

  it('delays the replies to a SLOW_ message', async () => {
    const started = performance.now();
    const replies: string[] = [];
    for await (const reply of echo.serverStreamingEcho({ message: slowMessage(60, 'x'), count: 2 }))
      replies.push(reply.message);
    expect(replies).toEqual(['echo: x', 'echo: x']);
    expect(performance.now() - started).toBeGreaterThanOrEqual(100);
  });

  it.each(['/echo.v1.EchoService/Nope', '/other.v1.Service/Call'])(
    'answers %s with UNIMPLEMENTED in a trailer frame',
    async (path) => {
      const client = createClient(
        EchoService,
        transport(() => path)
      );
      const err = await failure(client.unaryEcho({ message: 'x' }));
      expect(err.code).toBe(Code.Unimplemented);
      expect(err.rawMessage).toBe(`unknown method ${path}`);
    }
  );

  it('serves v1 reflection', async () => {
    const client = createClient(ServerReflection, transport());
    async function* requests() {
      yield { messageRequest: { case: 'listServices' as const, value: '' } };
    }
    const services: string[] = [];
    for await (const { messageResponse } of client.serverReflectionInfo(requests())) {
      if (messageResponse.case === 'listServicesResponse')
        services.push(...messageResponse.value.service.map((s) => s.name));
    }
    expect(services).toEqual(['echo.v1.EchoService']);
  });
});

describe('connectEcho handler: limits', () => {
  const client = createClient(
    EchoService,
    createTransport({
      baseUrl: 'http://localhost',
      useBinaryFormat: true,
      interceptors: [],
      acceptCompression: [],
      sendCompression: null,
      compressMinBytes: 1024,
      readMaxBytes: 10_000_000,
      writeMaxBytes: 10_000_000,
      httpClient: async (req) =>
        universalClientResponseFromFetch(
          await app.request(req.url, {
            method: req.method,
            headers: req.header,
            body: req.body ? streamOf(req.body) : null,
            duplex: 'half',
          } as RequestInit)
        ),
    })
  );
  function streamOf(chunks: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
    const iterator = chunks[Symbol.asyncIterator]();
    return new ReadableStream({
      async pull(controller) {
        const { done, value } = await iterator.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
    });
  }
  async function* repeat(message: string, times: number) {
    for (let n = 0; n < times; n++) yield { message };
  }
  const exhausted = { code: Code.ResourceExhausted };

  it('refuses a message over 1 MB', async () => {
    const message = 'x'.repeat(1_100_000);
    await expect(client.unaryEcho({ message })).rejects.toMatchObject(exhausted);
  });

  it('refuses a stream over 1 MB in total, or over 1,000 messages', async () => {
    const large = client.clientStreamingEcho(repeat('x'.repeat(100_000), 12));
    await expect(large).rejects.toMatchObject(exhausted);
    await expect(client.clientStreamingEcho(repeat('x', 1_001))).rejects.toMatchObject(exhausted);
    expect((await client.clientStreamingEcho(repeat('x', 1_000))).messageCount).toBe(1_000);
  });

  it('refuses a message by the length it declares, before the bytes arrive', async () => {
    const res = await app.request('http://localhost/echo.v1.EchoService/ClientStreamingEcho', {
      method: 'POST',
      headers: { 'content-type': 'application/grpc-web+proto' },
      body: new Uint8Array([0, 0x7f, 0xff, 0xff, 0xff]),
    });
    expect(await res.text()).toContain('grpc-status: 8');
  });
});
