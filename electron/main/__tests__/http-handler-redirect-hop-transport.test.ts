// @vitest-environment node
//
// The desktop fetcher used to fold proxy, client certificate and CA for the
// URL the user sent and reuse them on every redirect hop: a bypassed host
// that redirected to an external host skipped the proxy, and the first
// origin's (scoped or per-request) client certificate was presented to the
// redirect target. These tests drive the real IPC handler + undici against
// local origins and assert each hop gets the transport selected for its host.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { type AddressInfo, connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mockHandle = vi.hoisted(() => vi.fn());
const presentedCerts = vi.hoisted(() => [] as Array<string | undefined>);

vi.mock('electron', () => ({
  ipcMain: { handle: mockHandle, removeHandler: vi.fn() },
  session: { defaultSession: { resolveProxy: vi.fn() } },
}));
vi.mock('../security/env-proxy', () => ({ resolveEnvProxy: () => undefined }));
// Record which client cert each TLS hop would present; the material itself is
// placeholder text, so hand undici nothing to load.
vi.mock('../security/tls-material', () => ({
  buildTlsClientMaterial: (cfg: { clientCert?: { cert?: string } }) => {
    presentedCerts.push(cfg.clientCert?.cert);
    return {};
  },
}));

import { IPC } from '../../shared/channels';
import { registerHttpHandlerIPC } from '../handlers/http-handler';
import { type ExecutionPolicy, setExecutionPolicy } from '../security/execution-policy';

type IpcHandler = (e: unknown, p: unknown) => Promise<{ status: number; data: string }>;

function send(payload: Record<string, unknown>): Promise<{ status: number; data: string }> {
  const handler = mockHandle.mock.calls.find((c) => c[0] === IPC.http.request)?.[1] as IpcHandler;
  const event = {
    sender: { id: 9200, isDestroyed: () => false, once: vi.fn() },
    senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
  };
  return handler(event, { requestId: randomUUID(), method: 'GET', ...payload });
}

const basePolicy = (over: Partial<ExecutionPolicy> = {}): ExecutionPolicy => ({
  security: { allowLocalhost: true, allowPrivateIPs: false },
  proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
  timeout: 30_000,
  tls: { verifySsl: false, serverCipherOrder: false },
  certificates: { clientCertificates: [], caCertificates: [] },
  ...over,
});

const listen = (server: HttpServer | HttpsServer): Promise<number> =>
  new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  );
const close = (server: HttpServer | HttpsServer): Promise<void> =>
  new Promise((resolve) => server.close(() => resolve()));

describe('desktop redirect hops: proxy bypass is evaluated per hop', () => {
  let origin: HttpServer;
  let target: HttpServer;
  let proxy: HttpServer;
  let originPort: number;
  let targetPort: number;
  let proxyPort: number;
  const tunnelled: string[] = [];
  const direct: string[] = [];

  beforeAll(async () => {
    // External target, reached by name ("localhost") through the proxy.
    target = createHttpServer((req, res) => {
      direct.push(`target${req.url}`);
      res.writeHead(200).end('target');
    });
    targetPort = await listen(target);
    // Bypassed origin (127.0.0.1) that redirects to the external host.
    origin = createHttpServer((req, res) => {
      direct.push(`origin${req.url}`);
      res.writeHead(302, { location: `http://localhost:${targetPort}/landing` }).end();
    });
    originPort = await listen(origin);
    // Forward proxy: records every CONNECT / absolute-form target, then relays
    // to the local server on that port.
    proxy = createHttpServer((req, res) => {
      tunnelled.push(new URL(req.url ?? '').host);
      res.writeHead(200).end('via-proxy');
    });
    proxy.on('connect', (req, socket, head) => {
      tunnelled.push(req.url ?? '');
      const port = Number((req.url ?? '').split(':').pop());
      const upstream = netConnect(port, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    });
    proxyPort = await listen(proxy);
  });

  afterAll(async () => {
    await Promise.all([origin, target, proxy].map(close));
  });

  beforeEach(() => {
    tunnelled.length = 0;
    direct.length = 0;
    mockHandle.mockClear();
  });

  it('explicit proxy: a bypassed origin redirecting to an external host uses the proxy', async () => {
    setExecutionPolicy(basePolicy());
    registerHttpHandlerIPC();
    const res = await send({
      url: `http://127.0.0.1:${originPort}/start`,
      proxy: {
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: proxyPort,
        bypassList: ['127.0.0.1'],
      },
    });
    expect(res.status).toBe(200);
    expect(direct[0]).toBe('origin/start');
    expect(tunnelled).toEqual([`localhost:${targetPort}`]);
  });

  it('policy proxy: a bypassed origin redirecting to an external host uses the proxy', async () => {
    setExecutionPolicy(
      basePolicy({
        proxy: {
          enabled: true,
          type: 'http',
          host: '127.0.0.1',
          port: proxyPort,
          bypassList: ['127.0.0.1'],
        },
      })
    );
    registerHttpHandlerIPC();
    const res = await send({ url: `http://127.0.0.1:${originPort}/start` });
    expect(res.status).toBe(200);
    expect(direct[0]).toBe('origin/start');
    expect(tunnelled).toEqual([`localhost:${targetPort}`]);
  });
});

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasOpenssl)('desktop redirect hops: client certificate per hop', () => {
  let first: HttpsServer;
  let second: HttpsServer;
  let firstPort: number;
  let secondPort: number;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'restura-hop-cert-'));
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
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
        '-subj',
        '/CN=127.0.0.1',
      ],
      { stdio: 'ignore' }
    );
    const tls = {
      key: readFileSync(join(dir, 'key.pem'), 'utf-8'),
      cert: readFileSync(join(dir, 'cert.pem'), 'utf-8'),
    };
    second = createHttpsServer(tls, (_req, res) => res.writeHead(200).end('second'));
    secondPort = await listen(second);
    first = createHttpsServer(tls, (_req, res) =>
      res.writeHead(302, { location: `https://127.0.0.1:${secondPort}/landing` }).end()
    );
    firstPort = await listen(first);
  });

  afterAll(async () => {
    await Promise.all([first, second].map(close));
  });

  beforeEach(() => {
    presentedCerts.length = 0;
    mockHandle.mockClear();
  });

  const scoped = (id: string, port: number, cert: string) => ({
    id,
    host: '127.0.0.1',
    port,
    cert: { format: 'pem' as const, cert, key: 'KEY' },
  });

  it("does not present the first origin's scoped certificate to another origin", async () => {
    setExecutionPolicy(
      basePolicy({
        certificates: {
          clientCertificates: [scoped('first', firstPort, 'FIRST-CERT')],
          caCertificates: [],
        },
      })
    );
    registerHttpHandlerIPC();
    // The renderer folds the matched scoped cert into the IPC payload.
    const res = await send({
      url: `https://127.0.0.1:${firstPort}/start`,
      clientCert: { cert: 'FIRST-CERT', key: 'KEY' },
    });
    expect(res.status).toBe(200);
    expect(presentedCerts).toEqual(['FIRST-CERT', undefined]);
  });

  it("selects the redirect target's own scoped certificate", async () => {
    setExecutionPolicy(
      basePolicy({
        certificates: {
          clientCertificates: [
            scoped('first', firstPort, 'FIRST-CERT'),
            scoped('second', secondPort, 'SECOND-CERT'),
          ],
          caCertificates: [],
        },
      })
    );
    registerHttpHandlerIPC();
    const res = await send({ url: `https://127.0.0.1:${firstPort}/start` });
    expect(res.status).toBe(200);
    expect(presentedCerts).toEqual(['FIRST-CERT', 'SECOND-CERT']);
  });

  it('drops an explicit per-request certificate once the origin changes', async () => {
    setExecutionPolicy(basePolicy());
    registerHttpHandlerIPC();
    const res = await send({
      url: `https://127.0.0.1:${firstPort}/start`,
      clientCert: { cert: 'REQUEST-CERT', key: 'KEY' },
    });
    expect(res.status).toBe(200);
    expect(presentedCerts).toEqual(['REQUEST-CERT', undefined]);
  });
});
