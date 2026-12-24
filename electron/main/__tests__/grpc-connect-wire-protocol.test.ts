// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Duplex } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FAIL_TRIGGERS,
  type MockGrpcServerHandle,
  startMockGrpcServer,
} from '../../../e2e/mocks/grpcServer';
import { ensureCerts } from '../../../echo-local/certs';

vi.mock('../security/secret-handle-store', () => ({
  unwrapSecretValueMain: (v: unknown) => (typeof v === 'string' ? v : undefined),
}));

import {
  executeConnectServerStreamCollect,
  executeConnectUnary,
  runConnectStream,
} from '../handlers/grpc-connect';
import { resetProtocolFallbackStateForTests } from '../handlers/grpc-transport';

/**
 * Per-request wire protocol pinning on desktop (#914), against a real server
 * (the e2e mock's connect-node adapter on HTTP/1.1, which speaks gRPC-Web and
 * Connect but not native gRPC — native gRPC needs HTTP/2).
 */

const ECHO_PROTO = readFileSync(resolve(__dirname, '../../../e2e/mocks/proto/echo.proto'), 'utf8');

let server: MockGrpcServerHandle;

beforeAll(async () => {
  server = await startMockGrpcServer();
});

afterAll(async () => {
  await server.close();
});

beforeEach(resetProtocolFallbackStateForTests);

function args() {
  return {
    url: server.url,
    dial: { ip: '127.0.0.1', port: server.port, family: 4 as const },
    service: 'echo.v1.EchoService',
    method: 'UnaryEcho',
    protoContent: ECHO_PROTO,
    message: { message: 'hi' },
    metadata: {} as Record<string, string>,
    timeoutMs: 5000,
  };
}

describe('desktop gRPC wire protocol', () => {
  it('grpc-web: unary call succeeds over gRPC-Web', async () => {
    const r = await executeConnectUnary({ ...args(), wireProtocol: 'grpc-web' });
    expect(r.status).toBe(0);
    expect(r.message).toEqual({ message: 'echo: hi', index: 0 });
  });

  it('grpc-web: server-streaming collects every message', async () => {
    const r = await executeConnectServerStreamCollect({
      ...args(),
      method: 'ServerStreamingEcho',
      message: { message: 's', count: 3 },
      wireProtocol: 'grpc-web',
    });
    expect(r.status).toBe(0);
    expect(r.messages).toHaveLength(3);
  });

  it('connect: pins the Connect protocol (h2c port)', async () => {
    const h2cPort = Number(new URL(server.h2cUrl).port);
    const r = await executeConnectUnary({
      ...args(),
      url: server.h2cUrl,
      dial: { ip: '127.0.0.1', port: h2cPort, family: 4 as const },
      wireProtocol: 'connect',
    });
    expect(r.status).toBe(0);
  });

  it('grpc: pins native gRPC with no Connect fallback', async () => {
    const r = await executeConnectUnary({ ...args(), wireProtocol: 'grpc' });
    expect(r.status).not.toBe(0);
    expect(r.error).toBe('The server does not speak HTTP/2, which this call needs');
  });
});

/** The same calls against a server that only answers HTTP/1.1, and one that only answers HTTP/2. */
describe.each([
  ['HTTP/1.1', () => server.url],
  ['h2c', () => server.h2cUrl],
])('Connect against a server that only speaks %s', (_name, urlOf) => {
  const connectArgs = () => {
    const url = urlOf();
    return {
      ...args(),
      url,
      dial: { ip: '127.0.0.1', port: Number(new URL(url).port), family: 4 as const },
    };
  };

  for (const wireProtocol of ['connect', undefined] as const) {
    const label = wireProtocol ?? 'auto';

    it(`${label}: unary, on the first and on later calls`, async () => {
      server.reset();
      for (let i = 0; i < 2; i++) {
        const r = await executeConnectUnary({ ...connectArgs(), wireProtocol });
        expect(r.error).toBeUndefined();
        expect(r.message).toEqual({ message: 'echo: hi', index: 0 });
      }
      // Trying another HTTP version never runs a call twice.
      expect(server.unaryCount()).toBe(2);
    });

    it(`${label}: server streaming`, async () => {
      server.reset();
      const r = await executeConnectServerStreamCollect({
        ...connectArgs(),
        method: 'ServerStreamingEcho',
        message: { message: 's', count: 3 },
        wireProtocol,
      });
      expect(r.status).toBe(0);
      expect(r.messages).toHaveLength(3);
      expect(server.serverStreamCount()).toBe(1);
    });

    it(`${label}: client streaming, with what was already written`, async () => {
      const received: unknown[] = [];
      const closed = await new Promise<[number, string]>((done) => {
        const stream = runConnectStream(
          {
            ...connectArgs(),
            method: 'ClientStreamingEcho',
            message: {},
            wireProtocol,
          },
          {
            onMessage: (m) => received.push(m),
            onHeaders: () => {},
            onTrailers: () => {},
            onClose: (code, details) => done([code, details]),
            onCancelled: () => done([1, 'cancelled']),
          }
        );
        stream.write({ message: 'a' });
        stream.write({ message: 'b' });
        stream.end();
      });
      expect(closed).toEqual([0, 'OK']);
      expect(received).toEqual([{ messageCount: 2, concatenated: 'a|b' }]);
    });

    it(`${label}: a server error is the answer, with its headers`, async () => {
      server.reset();
      const r = await executeConnectUnary({
        ...connectArgs(),
        message: { message: FAIL_TRIGGERS.NotFound },
        metadata: {},
        wireProtocol,
      });
      expect(r.statusText).toBe('NOT_FOUND');
      expect(r.error).toBe('mock-server triggered FAIL_NOT_FOUND');
      expect(r.headers['content-type']).toMatch(/^application\//);
      expect(server.unaryCount()).toBe(1);
    });
  }
});

describe('Connect over https follows what the server offers (ALPN)', () => {
  const certDir = mkdtempSync(join(tmpdir(), 'restura-grpc-tls-'));
  const certs = ensureCerts({ dir: certDir });
  const received: string[] = [];
  const h1 = createHttpsServer({ key: certs.serverKey, cert: certs.serverCert }, (req, res) => {
    received.push(req.httpVersion);
    req.resume();
    res.writeHead(200, { 'content-type': 'application/proto' });
    res.end();
  });
  beforeAll(() => new Promise<void>((done) => h1.listen(0, '127.0.0.1', () => done())));
  afterAll(async () => {
    h1.closeAllConnections();
    await new Promise((done) => h1.close(done));
    rmSync(certDir, { recursive: true, force: true });
  });

  it('uses HTTP/1.1 when that is all the server offers', async () => {
    const { port } = h1.address() as AddressInfo;
    const r = await executeConnectUnary({
      ...args(),
      url: `https://127.0.0.1:${port}`,
      dial: { ip: '127.0.0.1', port, family: 4 },
      tls: { verifySsl: false },
      wireProtocol: 'connect',
    });
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(0);
    expect(received).toEqual(['1.1']);
  });
});

/** An `http://` target through a proxy gets a tunnel, not a plain socket, as its connection. */
describe('an HTTP/1.1-only server behind a proxy', () => {
  const open: Duplex[] = [];
  const proxy = createServer().on('connect', (req, client, head) => {
    const [host, port] = String(req.url).split(':');
    const upstream = connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 OK\r\n\r\n');
      upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    for (const socket of [client, upstream]) {
      open.push(socket);
      socket.on('error', () => socket.destroy());
    }
  });
  beforeAll(() => new Promise<void>((done) => proxy.listen(0, '127.0.0.1', () => done())));
  afterAll(() => {
    for (const socket of open) socket.destroy();
    return new Promise((done) => proxy.close(done));
  });

  it.each(['connect', 'grpc-web', undefined] as const)(
    'answers a %s call',
    async (wireProtocol) => {
      const { port } = proxy.address() as AddressInfo;
      const r = await executeConnectUnary({
        ...args(),
        dial: { port: server.port, proxy: { type: 'http', host: '127.0.0.1', port } },
        wireProtocol,
      });
      expect(r.error).toBeUndefined();
      expect(r.message).toEqual({ message: 'echo: hi', index: 0 });
    }
  );
});

it('bidirectional streaming says that it needs HTTP/2', async () => {
  const closed = await new Promise<[number, string]>((done) => {
    const stream = runConnectStream(
      { ...args(), method: 'BidirectionalEcho', wireProtocol: 'connect' },
      {
        onMessage: () => {},
        onHeaders: () => {},
        onTrailers: () => {},
        onClose: (code, details) => done([code, details]),
        onCancelled: () => done([1, 'cancelled']),
      }
    );
    stream.write({ message: 'a' });
    stream.end();
  });
  expect(closed[0]).not.toBe(0);
  expect(closed[1]).toBe('The server does not speak HTTP/2, which this call needs');
});
