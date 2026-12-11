/**
 * #1099 — `restura run` executes server-streaming gRPC over gRPC-Web and
 * Connect, collects the messages and trailers, and hands the messages to test
 * scripts as `rs.response.messages`. #1100 — a gRPC error's google.rpc status
 * details reach the outcome (and `pm.response.statusDetails`).
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { encodeGrpcWebFrame, GRPC_WEB_TRAILER_FLAG } from '@shared/protocol/grpc-web-framing';
import type { GrpcRequest } from '@shared/types';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LoadedRequest } from '../collectionLoader';
import { executeGrpc } from '../executors/grpc';
import { collectServerStream, type ServerStreamCall } from '../executors/grpc-stream';
import type { ExecuteOptions } from '../executors/types';
import { runTestScript } from '../scriptRunner';

const PROTO = `syntax = "proto3";
package echo;
message EchoRequest { string text = 1; }
service EchoService {
  rpc Echo(EchoRequest) returns (EchoRequest);
  rpc Watch(EchoRequest) returns (stream EchoRequest);
  rpc Bad(EchoRequest) returns (stream EchoRequest);
  rpc Hang(EchoRequest) returns (stream EchoRequest);
  rpc Upload(stream EchoRequest) returns (EchoRequest);
  rpc Chat(stream EchoRequest) returns (stream EchoRequest);
}
`;

const enc = new TextEncoder();

/** protobuf EchoRequest{ text } — field 1, length-delimited. */
function echoBytes(text: string): Uint8Array {
  const t = enc.encode(text);
  return new Uint8Array([0x0a, t.length, ...t]);
}

function connectEnvelope(json: unknown, flags = 0): Buffer {
  const payload = Buffer.from(JSON.stringify(json));
  const head = Buffer.alloc(5);
  head[0] = flags;
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

/** google.rpc.BadRequest{ field_violations: [{ field: "text", description: "empty" }] }. */
const BAD_REQUEST_B64 = Buffer.from([
  0x0a,
  0x0d,
  0x0a,
  0x04,
  ...Buffer.from('text'),
  0x12,
  0x05,
  ...Buffer.from('empty'),
]).toString('base64');

let server: Server;
let baseUrl: string;
const seenPaths: string[] = [];
const hanging: ServerResponse[] = [];

function grpcWebReply(res: ServerResponse, frames: Uint8Array[]): void {
  res.setHeader('content-type', 'application/grpc-web+proto');
  res.end(Buffer.concat(frames.map((f) => Buffer.from(f))));
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '';
      seenPaths.push(path);
      const ct = String(req.headers['content-type'] ?? '');
      const trailer = (text: string) => encodeGrpcWebFrame(enc.encode(text), GRPC_WEB_TRAILER_FLAG);
      if (ct.startsWith('application/grpc-web')) {
        if (path.endsWith('/Watch')) {
          grpcWebReply(res, [
            encodeGrpcWebFrame(echoBytes('a')),
            encodeGrpcWebFrame(echoBytes('b')),
            encodeGrpcWebFrame(echoBytes('c')),
            trailer('grpc-status: 0\r\nx-count: 3\r\n'),
          ]);
          return;
        }
        if (path.endsWith('/Bad')) {
          // A truncated length-delimited field: not a valid EchoRequest.
          grpcWebReply(res, [
            encodeGrpcWebFrame(new Uint8Array([0x0a, 0x09])),
            trailer('grpc-status: 0\r\n'),
          ]);
          return;
        }
        if (path.endsWith('/Hang')) {
          res.setHeader('content-type', 'application/grpc-web+proto');
          res.write(Buffer.from(encodeGrpcWebFrame(echoBytes('first'))));
          hanging.push(res);
          return;
        }
      }
      if (ct.startsWith('application/connect+json')) {
        res.setHeader('content-type', 'application/connect+json');
        if (path.endsWith('/Watch')) {
          res.end(
            Buffer.concat([
              connectEnvelope({ text: 'x' }),
              connectEnvelope({ text: 'y' }),
              connectEnvelope({ metadata: { 'x-count': ['2'] } }, 0x02),
            ])
          );
          return;
        }
        res.end(
          Buffer.concat([
            connectEnvelope({ text: 'x' }),
            connectEnvelope(
              {
                error: {
                  code: 'invalid_argument',
                  message: 'bad text',
                  details: [{ type: 'google.rpc.BadRequest', value: BAD_REQUEST_B64 }],
                },
              },
              0x02
            ),
          ])
        );
        return;
      }
      // Connect unary error with rich details.
      res.statusCode = 400;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          code: 'invalid_argument',
          message: 'bad text',
          details: [{ type: 'google.rpc.BadRequest', value: BAD_REQUEST_B64 }],
        })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const res of hanging) res.destroy();
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve()))
  );
});

beforeEach(() => {
  seenPaths.length = 0;
});

const opts: ExecuteOptions = { vars: {}, timeoutMs: 5000, allowLocalhost: true };
const runCtx = { collectionVars: {}, iterationData: {}, iteration: 0, iterationCount: 1 };

function item(extra: Partial<GrpcRequest> = {}): LoadedRequest {
  const request: GrpcRequest = {
    id: 'g1',
    name: 'Watch',
    type: 'grpc',
    methodType: 'server-streaming',
    url: baseUrl,
    service: 'echo.EchoService',
    method: 'Watch',
    metadata: [],
    message: '{"text":"hi"}',
    auth: { type: 'none' },
    schema: { kind: 'proto', fileName: 'echo.proto', text: PROTO },
    ...extra,
  };
  return { relativePath: 'g.grpc', folderPath: [], type: 'grpc', request };
}

describe('CLI gRPC server streaming over gRPC-Web (#1099)', () => {
  it('collects every message and the trailers, decoded with the saved schema', async () => {
    const outcome = await executeGrpc(item({ wireProtocol: 'grpc-web' }), opts);
    expect(seenPaths).toEqual(['/echo.EchoService/Watch']);
    expect(outcome.passed).toBe(true);
    expect(outcome.grpcStatus).toEqual({ code: 0, message: 'OK' });
    expect(outcome.responseTrailers).toMatchObject({ 'grpc-status': '0', 'x-count': '3' });
    expect(outcome.grpcStream).toEqual({
      messages: [{ text: 'a' }, { text: 'b' }, { text: 'c' }],
      received: 3,
      retained: 3,
      dropped: 0,
    });
    // The body is the JSON array of messages, as in the app's streaming run.
    expect(JSON.parse(outcome.responseBody ?? 'null')).toEqual([
      { text: 'a' },
      { text: 'b' },
      { text: 'c' },
    ]);
  });

  it('streams when only the schema says the method is server-streaming', async () => {
    const outcome = await executeGrpc(
      item({ wireProtocol: 'grpc-web', methodType: 'unary' }),
      opts
    );
    expect(outcome.passed).toBe(true);
    expect(outcome.grpcStream?.received).toBe(3);
  });

  it('exposes the messages and trailers to test scripts as rs.response.messages', async () => {
    const req = item({ wireProtocol: 'grpc-web' });
    const outcome = await executeGrpc(req, opts);
    const test = await runTestScript(
      `
      rs.test('count', () => rs.expect(rs.response.messages.count()).to.equal(3));
      rs.test('second', () => rs.expect(rs.response.messages.idx(1).text).to.equal('b'));
      rs.test('trailer', () => rs.expect(rs.response.trailers.get('x-count')).to.equal('3'));
      rs.test('body', () => rs.expect(rs.response.json()[2].text).to.equal('c'));
      `,
      req,
      outcome,
      {},
      runCtx
    );
    expect(test.errors).toEqual([]);
    expect(test.assertions.map((a) => a.passed)).toEqual([true, true, true, true]);
  });

  it('fails INTERNAL when a stream message does not decode with the schema', async () => {
    const outcome = await executeGrpc(item({ wireProtocol: 'grpc-web', method: 'Bad' }), opts);
    expect(outcome.passed).toBe(false);
    expect(outcome.grpcStatus?.code).toBe(13);
    expect(outcome.errorMessage).toMatch(/Failed to decode stream message #1/);
  });

  it('a cancelled run ends the stream CANCELLED with the messages so far', async () => {
    const controller = new AbortController();
    const pending = executeGrpc(item({ wireProtocol: 'grpc-web', method: 'Hang' }), {
      ...opts,
      signal: controller.signal,
    });
    await new Promise((r) => setTimeout(r, 150));
    controller.abort();
    const outcome = await pending;
    expect(outcome.passed).toBe(false);
    expect(outcome.grpcStatus?.code).toBe(1);
    expect(outcome.grpcStream?.messages).toEqual([{ text: 'first' }]);
  });

  it('honours the request deadline on a stream that never ends', async () => {
    const outcome = await executeGrpc(
      item({ wireProtocol: 'grpc-web', method: 'Hang', timeout: 200 }),
      opts
    );
    expect(outcome.grpcStatus?.code).toBe(4);
    expect(outcome.errorMessage).toMatch(/DEADLINE_EXCEEDED/);
  });

  it.each([
    ['Upload', 'client-streaming'],
    ['Chat', 'bidirectional-streaming'],
  ])('refuses %s (%s) by its schema with UNIMPLEMENTED', async (method, kind) => {
    const outcome = await executeGrpc(
      item({ wireProtocol: 'grpc-web', method, methodType: 'unary' }),
      opts
    );
    expect(outcome.grpcStatus?.code).toBe(12);
    expect(outcome.errorMessage).toContain(kind);
    expect(outcome.errorMessage).toMatch(/HTTP\/2 transport/);
    expect(seenPaths).toEqual([]);
  });
});

describe('CLI gRPC server streaming over Connect (#1099)', () => {
  it('runs an auto (Connect) server stream', async () => {
    const outcome = await executeGrpc(item({ schema: undefined }), opts);
    expect(outcome.passed).toBe(true);
    expect(outcome.grpcStream?.messages).toEqual([{ text: 'x' }, { text: 'y' }]);
    expect(outcome.responseTrailers).toEqual({ 'x-count': '2' });
  });

  it('carries an end-stream error and its status details', async () => {
    const outcome = await executeGrpc(item({ method: 'Fail', schema: undefined }), opts);
    expect(outcome.passed).toBe(false);
    expect(outcome.grpcStatus).toMatchObject({
      code: 3,
      message: 'INVALID_ARGUMENT',
      details: [
        {
          type: 'google.rpc.BadRequest',
          value: { fieldViolations: [{ field: 'text', description: 'empty' }] },
        },
      ],
    });
    expect(outcome.errorMessage).toBe('gRPC INVALID_ARGUMENT: bad text');
    // The messages before the error are kept.
    expect(outcome.grpcStream?.messages).toEqual([{ text: 'x' }]);
  });
});

describe('CLI gRPC status details (#1100)', () => {
  it('carries a unary Connect error’s details to the outcome and pm.response.statusDetails', async () => {
    const req = item({ methodType: 'unary', method: 'Echo', schema: undefined });
    const outcome = await executeGrpc(req, opts);
    expect(outcome.grpcStatus?.details).toEqual([
      {
        type: 'google.rpc.BadRequest',
        value: { fieldViolations: [{ field: 'text', description: 'empty' }] },
      },
    ]);
    const test = await runTestScript(
      `pm.test('details', () => pm.expect(pm.response.statusDetails[0].type).to.equal('google.rpc.BadRequest'));`,
      req,
      outcome,
      {},
      runCtx
    );
    expect(test.assertions.map((a) => a.passed)).toEqual([true]);
  });
});

describe('collectServerStream retention', () => {
  function fakeCall(count: number): ServerStreamCall {
    async function* events() {
      yield { type: 'headers' as const, headers: {} };
      for (let i = 0; i < count; i++) yield { type: 'message' as const, data: { n: i } };
      yield {
        type: 'end' as const,
        grpcStatus: 0,
        grpcStatusText: 'OK',
        trailers: { 'grpc-status': '0' },
        size: 10,
      };
    }
    return { events: events(), cancel: () => {} };
  }

  it('keeps the most recent messages past the window and counts the dropped ones', async () => {
    const collected = await collectServerStream(fakeCall(5), (d) => d, undefined, {
      maxMessages: 2,
      maxBytes: 1_000,
    });
    expect(collected.messages).toEqual([{ n: 3 }, { n: 4 }]);
    expect(collected.received).toBe(5);
    expect(collected.dropped).toBe(3);
    expect(collected.end.grpcStatus).toBe(0);
  });
});
