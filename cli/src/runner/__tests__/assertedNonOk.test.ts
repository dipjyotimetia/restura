import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { internalToOC } from '@shared/opencollection/from-internal';
import { serializeOpenCollectionYAML } from '@shared/opencollection/serializer';
import type { Collection, CollectionItem, GrpcRequest, SseRequest } from '@shared/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FAIL_TRIGGERS,
  type MockGrpcServerHandle,
  startMockGrpcServer,
} from '../../../../e2e/mocks/grpcServer';
import type { Reporter } from '../../reporters/types';
import { runCollection } from '../runner';

/**
 * A genuine non-OK server answer (SSE 404, gRPC NOT_FOUND) is not a transport
 * error: an assertion on it decides the verdict, as in the app's collection
 * runner. Without an assertion the item still fails with the reason.
 */

let http: Server;
let httpUrl: string;
let grpc: MockGrpcServerHandle;
let tmp: string;

beforeAll(async () => {
  http = createServer((_req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('nope');
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  httpUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  grpc = await startMockGrpcServer();
  tmp = await mkdtemp(join(tmpdir(), 'restura-nonok-'));
});

afterAll(async () => {
  http.closeAllConnections();
  await new Promise<void>((r) => http.close(() => r()));
  await grpc?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

class Quiet implements Reporter {
  onEnd(): void {}
}

const req = (item: GrpcRequest | SseRequest): CollectionItem => ({
  id: item.id,
  name: item.name,
  type: 'request',
  request: item,
});

function sse(id: string, testScript?: string): SseRequest {
  return {
    id,
    name: id,
    type: 'sse',
    url: `${httpUrl}/events`,
    headers: [],
    params: [],
    auth: { type: 'none' },
    ...(testScript ? { testScript } : {}),
  } as SseRequest;
}

function grpcItem(id: string, testScript?: string): GrpcRequest {
  return {
    id,
    name: id,
    type: 'grpc',
    methodType: 'unary',
    url: grpc.url,
    service: 'echo.v1.EchoService',
    method: 'UnaryEcho',
    metadata: [],
    message: JSON.stringify({ message: FAIL_TRIGGERS.NotFound }),
    auth: { type: 'none' },
    ...(testScript ? { testScript } : {}),
  } as GrpcRequest;
}

async function run(items: CollectionItem[]) {
  const file = join(tmp, `c-${Math.random().toString(36).slice(2)}.yml`);
  const collection = { id: 'c', name: 'NonOk', items } as Collection;
  await writeFile(file, serializeOpenCollectionYAML(internalToOC(collection)), 'utf-8');
  const result = await runCollection(
    file,
    { bail: false, timeoutMs: 5000, allowLocalhost: true, envVars: {}, sseDurationMs: 1000 },
    new Quiet()
  );
  return result.requests.map((r) => ({
    name: r.request.request.name,
    passed: r.passed,
    errorMessage: r.errorMessage,
  }));
}

describe('asserted non-OK answers (CLI parity with the app runner)', () => {
  it('an asserted SSE 404 passes; an unasserted one fails with the reason', async () => {
    const results = await run([
      req(sse('asserted', "pm.test('404', () => pm.expect(pm.response.code).to.equal(404));")),
      req(sse('bare')),
    ]);
    expect(results).toMatchInlineSnapshot(`
      [
        {
          "errorMessage": undefined,
          "name": "asserted",
          "passed": true,
        },
        {
          "errorMessage": "SSE upstream returned 404",
          "name": "bare",
          "passed": false,
        },
      ]
    `);
  });

  it('an asserted gRPC NOT_FOUND passes; an unasserted one fails with the reason', async () => {
    const results = await run([
      req(
        grpcItem(
          'asserted',
          "pm.test('not ok', () => pm.expect(pm.response.code).to.not.equal(200));"
        )
      ),
      req(grpcItem('bare')),
    ]);
    expect(results).toMatchInlineSnapshot(`
      [
        {
          "errorMessage": undefined,
          "name": "asserted",
          "passed": true,
        },
        {
          "errorMessage": "gRPC NOT_FOUND: mock-server triggered FAIL_NOT_FOUND",
          "name": "bare",
          "passed": false,
        },
      ]
    `);
  });

  it('a non-OK answer whose only pm.test is skipped (no callback) still fails', async () => {
    const results = await run([
      req(sse('todo', "pm.test('later');")),
      req(grpcItem('todoGrpc', "pm.test('later');")),
    ]);
    expect(Object.fromEntries(results.map((r) => [r.name, r.passed]))).toEqual({
      todo: false,
      todoGrpc: false,
    });
  });
});
