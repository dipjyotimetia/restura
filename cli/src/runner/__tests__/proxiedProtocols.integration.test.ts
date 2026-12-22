// A company network, on the wire: each protocol the CLI runs reaches an mTLS
// server signed by a private CA, by a name only the proxy can resolve, through
// an authenticated proxy given as `--proxy` or in the environment.
import { mkdtempSync, rmSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GrpcRequest, HttpRequest, SseRequest } from '@shared/types';
import type { Dispatcher } from 'undici';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EDGE_PROTO,
  type MockGrpcServerHandle,
  startMockGrpcServer,
} from '../../../../e2e/mocks/grpcServer';
import { type MockHttpServerHandle, startMockHttpServer } from '../../../../e2e/mocks/httpServer';
import { startMockMcpServer } from '../../../../e2e/mocks/mcpServer';
import {
  type MockProxyServerHandle,
  startMockProxyServer,
} from '../../../../e2e/mocks/proxyServer';
import { startMockSocksProxyServer } from '../../../../e2e/mocks/socksProxyServer';
import { startTlsFront, type TlsFrontHandle } from '../../../../e2e/mocks/tlsFront';
import { startMockWsServer } from '../../../../e2e/mocks/wsServer';
import { ensureCerts } from '../../../../echo-local/certs';
import { executeGrpc } from '../executors/grpc';
import { executeHttp } from '../executors/http';
import { executeSse } from '../executors/sse';
import type { ExecuteOptions, ExecuteOutcome } from '../executors/types';
import { executeWebSocket } from '../executors/websocket';
import { openCliMcpSession } from '../mcpSession';
import { buildDispatcher, h2UndiciFetcher, type TlsOptions } from '../undiciFetcher';

const HOST = 'svc.corp.test';
const USER = 'corp\\jane';
const PASSWORD = 'p@ss:w0rd';
const credentials = `${encodeURIComponent(USER)}:${encodeURIComponent(PASSWORD)}`;

const fronts: Record<string, TlsFrontHandle> = {};
const closers: Array<() => Promise<unknown>> = [];
let certs: ReturnType<typeof ensureCerts>;
let dir: string;
let http: MockHttpServerHandle;
let grpc: MockGrpcServerHandle;
let httpProxy: MockProxyServerHandle;
let httpsProxy: TlsFrontHandle;

const url = (scheme: string, service: string, path = ''): string =>
  `${scheme}://${HOST}:${fronts[service]?.port}${path}`;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'restura-cli-proxied-'));
  certs = ensureCerts({ dir, domain: HOST });
  http = await startMockHttpServer();
  grpc = await startMockGrpcServer();
  const [ws, mcp] = await Promise.all([startMockWsServer(), startMockMcpServer()]);
  const upstreams: Record<string, number> = {
    http: http.port,
    ws: ws.port,
    mcp: mcp.port,
    grpc: Number(new URL(grpc.url).port),
    grpcH2: Number(new URL(grpc.h2cUrl).port),
  };
  for (const [service, port] of Object.entries(upstreams)) {
    const front = await startTlsFront(port, {
      key: certs.serverKey,
      cert: certs.serverCert,
      ca: certs.caPem,
      requestCert: true,
      rejectUnauthorized: true,
      ALPNProtocols: service === 'grpcH2' ? ['h2'] : ['http/1.1'],
    });
    fronts[service] = front;
    closers.push(front.close);
  }
  httpProxy = await startMockProxyServer();
  httpsProxy = await startTlsFront(httpProxy.port, {
    key: certs.serverKey,
    cert: certs.serverCert,
  });
  closers.push(http.close, grpc.close, ws.close, mcp.close, httpsProxy.close, httpProxy.close);
}, 60_000);

afterAll(async () => {
  await Promise.all(closers.map((close) => close().catch(() => undefined)));
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  httpProxy.reset();
  httpProxy.setBasicAuth(USER, PASSWORD);
  for (const name of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy'])
    vi.stubEnv(name, '');
  vi.stubEnv('NO_PROXY', '');
  vi.stubEnv('no_proxy', '');
});
afterEach(() => vi.unstubAllEnvs());

type Via = '--proxy http' | '--proxy https' | 'HTTPS_PROXY http' | 'HTTPS_PROXY https';

/** The run options as `restura run` builds them, with the proxy given as `via`. */
function runOptions(via: Via, userInfo = credentials, tls?: TlsOptions): ExecuteOptions {
  const [source, kind] = via.split(' ');
  const port = kind === 'https' ? httpsProxy.port : httpProxy.port;
  const proxy = `${kind}://${userInfo}@127.0.0.1:${port}`;
  if (source === 'HTTPS_PROXY') vi.stubEnv('HTTPS_PROXY', proxy);
  const runTls = tls ?? {
    ca: certs.caPem.toString(),
    cert: certs.clientCert.toString(),
    key: certs.clientKey.toString(),
  };
  const explicit = source === '--proxy' ? proxy : undefined;
  const dispatcher = buildDispatcher(runTls, explicit, false);
  return {
    vars: {},
    allowLocalhost: false,
    timeoutMs: 6_000,
    tls: runTls,
    ...(explicit ? { proxy: explicit } : {}),
    ...(dispatcher ? { dispatcher } : {}),
  } as ExecuteOptions;
}

const httpItem = (settings?: HttpRequest['settings']) => ({
  relativePath: 'h.http',
  folderPath: [],
  type: 'http' as const,
  request: {
    id: 'h',
    name: 'H',
    type: 'http',
    method: 'GET',
    url: url('https', 'http', '/json'),
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...(settings ? { settings } : {}),
  } as HttpRequest,
});

const grpcItem = (
  service: string,
  extra: Partial<GrpcRequest>
): Parameters<typeof executeGrpc>[0] => ({
  relativePath: 'g.grpc',
  folderPath: [],
  type: 'grpc',
  request: {
    id: 'g',
    name: 'G',
    type: 'grpc',
    methodType: 'unary',
    url: url('https', service),
    service: 'edge.v1.EdgeService',
    method: 'get_item',
    metadata: [],
    message: '{"note":"hi"}',
    auth: { type: 'none' },
    schema: { kind: 'proto', fileName: 'edge.proto', text: EDGE_PROTO },
    ...extra,
  } as GrpcRequest,
});

const ok = (outcome: ExecuteOutcome): void => {
  expect(outcome.errorMessage).toBeUndefined();
  expect(outcome.passed).toBe(true);
};

const exchanges: Record<string, (options: ExecuteOptions) => Promise<string>> = {
  async HTTP(options) {
    ok(await executeHttp(httpItem(), options));
    return 'http';
  },
  async SSE(options) {
    const request = {
      id: 's',
      name: 'S',
      type: 'sse',
      url: url('https', 'http', '/stream/sse'),
      headers: [],
      params: [],
      auth: { type: 'none' },
    } as unknown as SseRequest;
    const outcome = await executeSse(
      { relativePath: 's.sse', folderPath: [], type: 'sse', request },
      options
    );
    ok(outcome);
    expect(outcome.streamEvents?.length).toBeGreaterThan(0);
    return 'http';
  },
  async WebSocket(options) {
    const outcome = await executeWebSocket(
      { url: url('wss', 'ws', '/echo'), initialMessage: 'ping' },
      { ...options, wsDurationMs: 3_000, wsMaxMessages: 1 }
    );
    ok(outcome);
    expect(outcome.streamEvents?.some((e) => e.event === 'message')).toBe(true);
    return 'ws';
  },
  async 'gRPC-Web'(options) {
    ok(await executeGrpc(grpcItem('grpc', { wireProtocol: 'grpc-web' }), options));
    return 'grpc';
  },
  async 'gRPC over Connect'(options) {
    ok(await executeGrpc(grpcItem('grpc', {}), options));
    return 'grpc';
  },
  async 'gRPC client stream (HTTP/2)'(options) {
    ok(
      await executeGrpc(
        grpcItem('grpcH2', {
          service: 'echo.v1.EchoService',
          method: 'ClientStreamingEcho',
          message: '{}',
          methodType: 'client-streaming',
        }),
        options
      )
    );
    return 'grpcH2';
  },
  async MCP(options) {
    const session = await openCliMcpSession({
      url: url('https', 'mcp', '/mcp'),
      transport: 'streamable-http',
      headers: {},
      allowLocalhost: false,
      timeoutMs: 6_000,
      ...(options.tls ? { tls: options.tls } : {}),
      ...(options.proxy ? { proxy: options.proxy } : {}),
      ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
    });
    await session.close();
    return 'mcp';
  },
};

const vias: Via[] = ['--proxy http', '--proxy https', 'HTTPS_PROXY http', 'HTTPS_PROXY https'];

describe.each(vias)('through %s, with sign-in, a private CA and a client certificate', (via) => {
  it.each(Object.keys(exchanges))('%s', async (name) => {
    const service = await exchanges[name]?.(runOptions(via));
    expect(httpProxy.connectHosts()).toContain(`${HOST}:${fronts[service ?? '']?.port}`);
    expect(fronts[service ?? '']?.clientNames().length).toBeGreaterThan(0);
  });
});

describe('proxy edge cases', () => {
  it.each(vias)('%s: a refused sign-in fails every protocol with the 407', async (via) => {
    const options = runOptions(via, 'corp:wrong');
    const sse = { ...httpItem().request, type: 'sse', url: url('https', 'http', '/stream/sse') };
    const outcomes = await Promise.all([
      executeHttp(httpItem(), options),
      executeSse(
        { relativePath: 's', folderPath: [], type: 'sse', request: sse as unknown as SseRequest },
        options
      ),
      executeWebSocket({ url: url('wss', 'ws', '/echo') }, options),
      executeGrpc(grpcItem('grpc', { wireProtocol: 'grpc-web' }), options),
    ]);
    await expect(exchanges.MCP?.(options)).rejects.toThrow(/407/);
    for (const outcome of outcomes) {
      expect(outcome.passed).toBe(false);
      expect(outcome.errorMessage).toMatch(/407/);
    }
  });

  it.each(vias)("%s: a request's own CA and certificate still use the proxy", async (via) => {
    // Nothing on the command line: the saved request carries the TLS material.
    const [, kind] = via.split(' ');
    const options = runOptions(
      via,
      credentials,
      kind === 'https' ? { ca: certs.caPem.toString() } : {}
    );
    ok(
      await executeHttp(
        httpItem({
          caCert: { pem: certs.caPem.toString() },
          clientCert: {
            format: 'pem',
            cert: certs.clientCert.toString(),
            key: certs.clientKey.toString(),
          },
        } as HttpRequest['settings']),
        options
      )
    );
    expect(httpProxy.connectHosts()).toHaveLength(1);
  });

  it('HTTP and MCP go through a SOCKS5 variable, and WebSocket refuses it', async () => {
    const socks = await startMockSocksProxyServer();
    vi.stubEnv('HTTPS_PROXY', `socks5://127.0.0.1:${socks.port}`);
    const base = runOptions('--proxy http');
    const options = {
      ...base,
      proxy: undefined,
      dispatcher: buildDispatcher(base.tls, undefined, false) as never,
    };
    ok(await executeHttp(httpItem(), options));
    await exchanges.MCP?.(options);
    expect(new Set(socks.connectHosts()).size).toBe(2);
    const refused = await executeWebSocket({ url: url('wss', 'ws', '/echo') }, options);
    expect(refused.errorMessage).toMatch(/Unsupported proxy scheme "socks5:"/);
    const h2 = h2UndiciFetcher(false, false, base.tls);
    await expect(
      h2({ url: url('https', 'grpcH2'), method: 'POST', headers: {} } as never)
    ).rejects.toThrow(/Unsupported proxy scheme "socks5:"/);
    await socks.close();
  });

  it('a SOCKS5 HTTP_PROXY does not cost an https:// HTTPS_PROXY its CA', async () => {
    vi.stubEnv('HTTP_PROXY', 'socks5://127.0.0.1:1');
    ok(await executeHttp(httpItem(), runOptions('HTTPS_PROXY https')));
    expect(httpProxy.connectHosts()).toHaveLength(1);
  });

  it('closing the env proxy dispatcher closes its proxy connections', async () => {
    const options = runOptions('HTTPS_PROXY http');
    ok(await executeHttp(httpItem(), options));
    await (options.dispatcher as Dispatcher).close();
    const after = await executeHttp(httpItem(), options);
    expect(after.errorMessage).toMatch(/closed|destroyed/);
  });

  it('gives up on a WebSocket server that never answers through the proxy', async () => {
    const silent = createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    const outcome = await executeWebSocket(
      { url: `ws://${HOST}:${port}/` },
      { ...runOptions('--proxy http'), timeoutMs: 200 }
    );
    silent.close();
    expect(outcome.errorMessage).toMatch(/handshake has timed out/);
  });

  it('NO_PROXY ranges and this machine are dialled directly', async () => {
    const options = { ...runOptions('HTTPS_PROXY http'), allowLocalhost: true };
    vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:1');
    const local = await executeHttp(
      {
        ...httpItem(),
        request: { ...httpItem().request, url: `http://127.0.0.1:${http.port}/json` },
      },
      { ...options, dispatcher: buildDispatcher(options.tls, undefined, true) as never }
    );
    ok(local);
    expect(httpProxy.connectHosts()).toEqual([]);
  });
});
