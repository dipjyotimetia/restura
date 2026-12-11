import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { executeWebSocket } from '../executors/websocket';
import { withRetry } from '../retry';

/**
 * WebSocket handshake failures are classified like the other executors'
 * (#10), and the run's TLS options reach the handshake (#13).
 */

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

function makeCert(dir: string): { key: string; cert: string } {
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-nodes',
      '-days',
      '1',
      '-newkey',
      'rsa:2048',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' }
  );
  return { key: readFileSync(keyPath, 'utf-8'), cert: readFileSync(certPath, 'utf-8') };
}

let busy: Server;
let busyUrl: string;
let tlsServer: HttpsServer | undefined;
let tlsUrl = '';
let pem: { key: string; cert: string } | undefined;

beforeAll(async () => {
  busy = createHttpServer((_req, res) => {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('busy');
  });
  await new Promise<void>((r) => busy.listen(0, '127.0.0.1', r));
  busyUrl = `ws://127.0.0.1:${(busy.address() as AddressInfo).port}/`;
  if (hasOpenssl) {
    pem = makeCert(mkdtempSync(join(tmpdir(), 'restura-ws-tls-')));
    tlsServer = createHttpsServer({ key: pem.key, cert: pem.cert });
    const wss = new WebSocketServer({ server: tlsServer });
    wss.on('connection', (socket) => socket.send('hi'));
    await new Promise<void>((r) => tlsServer?.listen(0, '127.0.0.1', r));
    tlsUrl = `wss://127.0.0.1:${(tlsServer.address() as AddressInfo).port}/`;
  }
});

afterAll(async () => {
  busy.closeAllConnections();
  await new Promise<void>((r) => busy.close(() => r()));
  if (tlsServer) {
    tlsServer.closeAllConnections();
    await new Promise<void>((r) => tlsServer?.close(() => r()));
  }
});

async function closedPort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const BASE = { vars: {}, timeoutMs: 2000, allowLocalhost: true, wsDurationMs: 300 } as const;

describe('WebSocket handshake failures', () => {
  it('a refused connection is a transport error that default retry retries', async () => {
    const url = `ws://127.0.0.1:${await closedPort()}/`;
    let calls = 0;
    const out = await withRetry(
      () => {
        calls++;
        return executeWebSocket({ url }, BASE);
      },
      { retries: 2, retryOn: ['network', '5xx'], baseDelayMs: 1 }
    );
    expect({
      calls,
      status: out.status,
      transportError: out.transportError,
    }).toMatchInlineSnapshot(`
      {
        "calls": 3,
        "status": 0,
        "transportError": true,
      }
    `);
  });

  it('an HTTP answer to the upgrade carries its real status', async () => {
    let calls = 0;
    const out = await withRetry(
      () => {
        calls++;
        return executeWebSocket({ url: busyUrl }, BASE);
      },
      { retries: 1, retryOn: ['network', '5xx'], baseDelayMs: 1 }
    );
    expect({
      calls,
      status: out.status,
      transportError: out.transportError,
      errorMessage: out.errorMessage,
    }).toMatchInlineSnapshot(`
      {
        "calls": 2,
        "errorMessage": "Unexpected server response: 503",
        "status": 503,
        "transportError": undefined,
      }
    `);
  });
});

describe('WebSocket handshake rejection is a server answer', () => {
  it("keeps the rejected answer's headers, so test assertions can decide it", async () => {
    const out = await executeWebSocket({ url: busyUrl }, BASE);
    expect(out.status).toBe(503);
    expect(out.passed).toBe(false);
    expect(out.transportError).toBeUndefined();
    expect(out.responseHeaders?.['content-type']).toBe('text/plain');
    expect(out.errorMessage).toBe('Unexpected server response: 503');
  });
});

describe.skipIf(!hasOpenssl)('WebSocket TLS options', () => {
  it('rejects a self-signed server by default', async () => {
    const out = await executeWebSocket({ url: tlsUrl }, BASE);
    expect(out.passed).toBe(false);
  });

  it('honours --insecure and --ca', async () => {
    const insecure = await executeWebSocket(
      { url: tlsUrl },
      { ...BASE, tls: { rejectUnauthorized: false } }
    );
    expect(insecure.passed).toBe(true);
    const ca = await executeWebSocket({ url: tlsUrl }, { ...BASE, tls: { ca: pem?.cert } });
    expect(ca.passed).toBe(true);
  });

  it('warns that --proxy is not applied to WebSocket', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await executeWebSocket(
        { url: tlsUrl },
        { ...BASE, tls: { rejectUnauthorized: false }, proxy: 'http://proxy.example:3128' }
      );
      expect(write.mock.calls.map((c) => String(c[0])).join('')).toMatch(
        /WARNING: --proxy is not applied to WebSocket/
      );
    } finally {
      write.mockRestore();
    }
  });
});
