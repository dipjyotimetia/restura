/**
 * #1099 — `restura run` executes client and bidi streaming gRPC over Connect,
 * half-duplex on HTTP/2 (h2c here): every outbound message is sent, the stream
 * half-closes, and the replies and trailers are collected for scripts.
 */
import { createServer, type Http2Server } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { create, type DescService } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { registryFromProtoText } from '@shared/protocol/grpc-registry';
import type { GrpcRequest } from '@shared/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LoadedRequest } from '../collectionLoader';
import { executeGrpc } from '../executors/grpc';
import type { ExecuteOptions } from '../executors/types';
import { runTestScript } from '../scriptRunner';

const PROTO = `syntax = "proto3";
package chat.v1;
message Line { string text = 1; int64 seq = 2; }
service Chat {
  rpc Upload(stream Line) returns (Line);
  rpc Talk(stream Line) returns (stream Line);
  rpc Reject(stream Line) returns (stream Line);
}`;
const registry = registryFromProtoText(PROTO);
const CHAT = registry.getService('chat.v1.Chat') as DescService;
const LINE = registry.getMessage('chat.v1.Line')!;

interface Line {
  text: string;
  seq: bigint;
}

let server: Http2Server;
let baseUrl: string;

beforeAll(async () => {
  const handler = connectNodeAdapter({
    routes(router) {
      router.service(CHAT, {
        async upload(lines: AsyncIterable<Line>, ctx: { responseTrailer: Headers }) {
          const seen: string[] = [];
          let total = 0n;
          for await (const line of lines) {
            seen.push(line.text);
            total += line.seq;
          }
          ctx.responseTrailer.set('x-received', String(seen.length));
          return create(LINE, { text: seen.join(','), seq: total });
        },
        async *talk(lines: AsyncIterable<Line>) {
          for await (const line of lines) yield create(LINE, { text: `echo ${line.text}` });
        },
        // biome-ignore lint/correctness/useYield: the stream fails before any reply
        async *reject(lines: AsyncIterable<Line>) {
          for await (const _ of lines) {
            // drain
          }
          throw new ConnectError('chat is closed', Code.FailedPrecondition);
        },
      } as never);
    },
  });
  server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const opts: ExecuteOptions = { vars: { who: 'ann' }, timeoutMs: 5000, allowLocalhost: true };
const runCtx = { collectionVars: {}, iterationData: {}, iteration: 0, iterationCount: 1 };

function item(extra: Partial<GrpcRequest> = {}): LoadedRequest {
  const request: GrpcRequest = {
    id: 'c1',
    name: 'Upload',
    type: 'grpc',
    methodType: 'client-streaming',
    url: baseUrl,
    service: 'chat.v1.Chat',
    method: 'Upload',
    metadata: [],
    message: '[{"text":"{{who}}","seq":1},{"text":"bob","seq":"9007199254740993"}]',
    auth: { type: 'none' },
    ...extra,
  };
  return { relativePath: 'c.grpc', folderPath: [], type: 'grpc', request };
}

describe('CLI gRPC client streaming over Connect (#1099)', () => {
  it('sends every array element as a message and reports the one reply as the body', async () => {
    const outcome = await executeGrpc(item(), opts);
    expect(outcome.errorMessage).toBeUndefined();
    expect(outcome.passed).toBe(true);
    expect(outcome.grpcStatus).toEqual({ code: 0, message: 'OK' });
    // int64 past 2^53 keeps its precision end to end (proto3 JSON string).
    expect(JSON.parse(outcome.responseBody ?? 'null')).toEqual({
      text: 'ann,bob',
      seq: '9007199254740994',
    });
    expect(outcome.responseTrailers).toMatchObject({ 'x-received': '2' });
    expect(outcome.grpcStream?.received).toBe(1);
  });

  it('a single object is one message; an empty body is an empty stream', async () => {
    const one = await executeGrpc(item({ message: '{"text":"solo","seq":2}' }), opts);
    expect(JSON.parse(one.responseBody ?? 'null')).toEqual({ text: 'solo', seq: '2' });
    const none = await executeGrpc(item({ message: '' }), opts);
    expect(none.passed).toBe(true);
    expect(none.responseTrailers).toMatchObject({ 'x-received': '0' });
  });

  it('runs a schema-less (auto) request: Connect JSON needs no saved schema', async () => {
    const outcome = await executeGrpc(item({ schema: undefined }), opts);
    expect(outcome.passed).toBe(true);
  });
});

describe('CLI gRPC bidi streaming over Connect on HTTP/2 (#1099)', () => {
  const talk = (extra: Partial<GrpcRequest> = {}) =>
    item({
      name: 'Talk',
      method: 'Talk',
      methodType: 'bidirectional-streaming',
      message: '[{"text":"a"},{"text":"b"},{"text":"c"}]',
      ...extra,
    });

  it('collects every reply for rs.response.messages', async () => {
    const req = talk();
    const outcome = await executeGrpc(req, opts);
    expect(outcome.passed).toBe(true);
    expect(outcome.grpcStream?.messages).toEqual([
      { text: 'echo a' },
      { text: 'echo b' },
      { text: 'echo c' },
    ]);
    const test = await runTestScript(
      `
      rs.test('count', () => rs.expect(rs.response.messages.count()).to.equal(3));
      rs.test('last', () => rs.expect(rs.response.messages.idx(2).text).to.equal('echo c'));
      `,
      req,
      outcome,
      {},
      runCtx
    );
    expect(test.errors).toEqual([]);
    expect(test.assertions.map((a) => a.passed)).toEqual([true, true]);
  });

  it("fails with the server's status when the stream ends in an error", async () => {
    const outcome = await executeGrpc(talk({ method: 'Reject' }), opts);
    expect(outcome.passed).toBe(false);
    expect(outcome.grpcStatus?.code).toBe(9);
    expect(outcome.errorMessage).toMatch(/FAILED_PRECONDITION: chat is closed/);
  });

  it('refuses a gRPC-Web pinned bidi request by its schema, naming Connect as the way', async () => {
    const outcome = await executeGrpc(
      talk({ wireProtocol: 'grpc-web', schema: { kind: 'proto', text: PROTO } }),
      opts
    );
    expect(outcome.grpcStatus?.code).toBe(12);
    expect(outcome.errorMessage).toMatch(/gRPC-Web has no bidirectional-streaming support/);
  });

  it('refuses a loopback target without --allow-localhost (SSRF guard on the HTTP/2 path)', async () => {
    const outcome = await executeGrpc(talk(), { ...opts, allowLocalhost: false });
    expect(outcome.passed).toBe(false);
    expect(outcome.grpcStream?.received ?? 0).toBe(0);
  });
});
