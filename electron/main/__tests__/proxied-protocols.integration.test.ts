// @vitest-environment node
//
// A company network, on the wire: every protocol's real IPC handler reaches an
// mTLS server signed by a private CA, by a name only the proxy can resolve,
// through an authenticated HTTP, HTTPS or SOCKS5 proxy from Settings.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { Connection } from '@platformatic/kafka';
import mqttPacket from 'mqtt-packet';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebSocketStream, WebSocketServer } from 'ws';
import type * as IpcUtils from '../ipc/ipc-utils';

type Handler = (event: unknown, payload: unknown) => Promise<unknown>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
/** Chromium's part of an automatic proxy: which proxy to use for an address. */
const autoProxy = vi.hoisted(() => ({
  setProxy: vi.fn(async (_config: unknown) => {}),
  resolveProxy: vi.fn(async (_url: string) => 'DIRECT'),
}));
const emitted = vi.hoisted(() => [] as Array<{ channel: string; payload: unknown }>);

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  session: { fromPartition: () => autoProxy },
  webContents: { fromId: () => undefined },
  app: { getPath: () => tmpdir(), on: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
}));
vi.mock('../ipc/ipc-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof IpcUtils>()),
  emitTo: (_id: number, channel: string, payload: unknown) => emitted.push({ channel, payload }),
}));

import {
  EDGE_PROTO,
  type MockGrpcServerHandle,
  startMockGrpcServer,
} from '../../../e2e/mocks/grpcServer';
import { type MockHttpServerHandle, startMockHttpServer } from '../../../e2e/mocks/httpServer';
import { startMockMcpServer } from '../../../e2e/mocks/mcpServer';
import { NTLM_FIXTURE } from '../../../e2e/mocks/ntlmRoute';
import { type MockProxyServerHandle, startMockProxyServer } from '../../../e2e/mocks/proxyServer';
import { startMockSocketIOServer } from '../../../e2e/mocks/socketioServer';
import {
  type MockSocksProxyHandle,
  startMockSocksProxyServer,
} from '../../../e2e/mocks/socksProxyServer';
import { startTlsFront, type TlsFrontHandle } from '../../../e2e/mocks/tlsFront';
import { startMockWsServer } from '../../../e2e/mocks/wsServer';
import { bindLocalhost, closeServer } from '../../../e2e/utils/serverHelpers';
import { ensureCerts } from '../../../echo-local/certs';
import { registerGrpcHandlerIPC } from '../handlers/grpc-handler';
import { registerGrpcReflectionIPC } from '../handlers/grpc-reflection-handler';
import { registerHttpHandlerIPC } from '../handlers/http-handler';
import { buildClientOptions } from '../handlers/kafka/client-options';
import { kafkaErrorMessage } from '../handlers/kafka/kafka-error-message';
import { createKafkaRegistryClient } from '../handlers/kafka/registry';
import { registerMcpHandlerIPC, stopMcpCleanup } from '../handlers/mcp-handler';
import { registerMqttHandlerIPC } from '../handlers/mqtt-handler';
import { registerSocketIoHandlerIPC, stopSocketIoCleanup } from '../handlers/socketio-handler';
import { registerSseHandlerIPC, stopSseCleanup } from '../handlers/sse-handler';
import { registerWebSocketHandlerIPC, stopWebSocketCleanup } from '../handlers/websocket-handler';
import { setExecutionPolicy } from '../security/execution-policy';

const HOST = 'svc.corp.test';
const USER = 'corp\\jane';
const PASSWORD = 'p@ss:w0rd';

type Result = Record<string, unknown> & { success?: boolean; error?: string };
const event = {
  sender: { id: 11, isDestroyed: () => false, once: vi.fn(), on: vi.fn(), send: vi.fn() },
  senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
};
const invoke = (channel: string, payload: unknown): Promise<Result> => {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`No handler registered for ${channel}`);
  return handler(event, payload) as Promise<Result>;
};

/** Resolves with the first event emitted on `channel`; fails on its error channel. */
async function emittedOn(channel: string): Promise<unknown> {
  const failure = channel.replace(/^(\w+):\w+/, '$1:error');
  const hit = await vi.waitFor(
    () => {
      const found = emitted.find((e) => e.channel === channel || e.channel === failure);
      if (!found) throw new Error(`nothing on ${channel}: ${emitted.map((e) => e.channel)}`);
      return found;
    },
    { timeout: 4_000, interval: 20 }
  );
  if (hit.channel === failure) throw new Error(`error event: ${JSON.stringify(hit.payload)}`);
  return hit.payload;
}

/** Just enough MQTT broker to accept a session. */
function serveMqtt(stream: Duplex): void {
  const parser = mqttPacket.parser();
  parser.on('packet', (packet) => {
    if (packet.cmd !== 'connect') return;
    stream.write(mqttPacket.generate({ cmd: 'connack', returnCode: 0, sessionPresent: false }));
  });
  stream.on('data', (chunk) => parser.parse(chunk));
  stream.on('error', () => {});
}

const closers: Array<() => Promise<unknown>> = [];
const ports: Record<string, number> = {};
const fronts: Record<string, TlsFrontHandle> = {};
let certs: ReturnType<typeof ensureCerts>;
let dir: string;
let http: MockHttpServerHandle;
let grpc: MockGrpcServerHandle;
let httpProxy: MockProxyServerHandle;
let httpsProxy: TlsFrontHandle;
let socksProxy: MockSocksProxyHandle;

const url = (scheme: string, service: string, path = ''): string =>
  `${scheme}://${HOST}:${ports[service]}${path}`;

type ProxyKind = 'http' | 'https' | 'socks5' | 'http with NTLM' | 'https with NTLM' | 'system';

function configure(
  kind: ProxyKind,
  {
    password,
    bypassList = [] as string[],
    clientCert = true,
  }: {
    password?: string;
    bypassList?: string[];
    clientCert?: boolean;
  } = {}
): void {
  const type = kind.split(' ')[0] as 'http' | 'https' | 'socks5' | 'system';
  const ntlm = kind.endsWith('NTLM');
  if (ntlm) httpProxy.requireNtlm();
  else httpProxy.setBasicAuth(USER, PASSWORD);
  const port = {
    http: httpProxy.port,
    https: httpsProxy.port,
    socks5: socksProxy.port,
    // Settings keeps the last host and port; an automatic proxy must ignore them.
    system: 1,
  }[type];
  autoProxy.resolveProxy.mockResolvedValue(`PROXY 127.0.0.1:${httpProxy.port}; DIRECT`);
  const auth = ntlm
    ? {
        username: `${NTLM_FIXTURE.domain}\\${NTLM_FIXTURE.username}`,
        password: { kind: 'inline' as const, value: password ?? NTLM_FIXTURE.password },
        scheme: 'ntlm' as const,
      }
    : { username: USER, password: { kind: 'inline' as const, value: password ?? PASSWORD } };
  setExecutionPolicy({
    security: { allowLocalhost: true, allowPrivateIPs: false },
    proxy: {
      enabled: true,
      type,
      host: '127.0.0.1',
      port,
      bypassList,
      auth,
    },
    timeout: 8_000,
    tls: { verifySsl: true, serverCipherOrder: false, minTlsVersion: 'TLSv1.2' },
    certificates: {
      caCert: { pem: certs.caPem.toString() },
      ...(clientCert
        ? {
            clientCert: {
              format: 'pem' as const,
              cert: certs.clientCert.toString(),
              key: certs.clientKey.toString(),
            },
          }
        : {}),
      clientCertificates: [],
      caCertificates: [],
    },
  });
}

const tunnelled = (): string[] => [...httpProxy.connectHosts(), ...socksProxy.connectHosts()];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'restura-proxied-'));
  certs = ensureCerts({ dir, domain: HOST });
  const [ws, sio, mcp] = await Promise.all([
    startMockWsServer(),
    startMockSocketIOServer(),
    startMockMcpServer(),
  ]);
  http = await startMockHttpServer();
  grpc = await startMockGrpcServer();

  const sockets = new Set<Socket>();
  const mqttTcp = createServer((socket) => {
    sockets.add(socket);
    serveMqtt(socket);
  });
  const mqttTcpPort = await bindLocalhost(mqttTcp);
  const mqttWs = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => mqttWs.once('listening', resolve));
  mqttWs.on('connection', (socket) => serveMqtt(createWebSocketStream(socket)));
  const mqttWsPort = (mqttWs.address() as { port: number }).port;

  const upstreams: Record<string, number> = {
    http: http.port,
    ws: ws.port,
    sio: sio.port,
    mcp: mcp.port,
    grpc: Number(new URL(grpc.h2cUrl).port),
    grpcWeb: Number(new URL(grpc.url).port),
    mqtt: mqttTcpPort,
    mqttWs: mqttWsPort,
  };
  for (const [service, port] of Object.entries(upstreams)) {
    const front = await startTlsFront(port, {
      key: certs.serverKey,
      cert: certs.serverCert,
      ca: certs.caPem,
      requestCert: true,
      rejectUnauthorized: true,
      ALPNProtocols: service === 'grpc' ? ['h2'] : ['http/1.1'],
    });
    fronts[service] = front;
    ports[service] = front.port;
    closers.push(front.close);
  }
  closers.push(
    http.close,
    grpc.close,
    ws.close,
    sio.close,
    mcp.close,
    async () => {
      for (const socket of sockets) socket.destroy();
      await closeServer(mqttTcp);
    },
    async () => {
      for (const client of mqttWs.clients) client.terminate();
      mqttWs.close();
    }
  );

  httpProxy = await startMockProxyServer();
  // The proxy's certificate comes from the company CA as well.
  httpsProxy = await startTlsFront(httpProxy.port, {
    key: certs.serverKey,
    cert: certs.serverCert,
    // Speaks only HTTP/1.1 behind this, so a client that offers h2 here fails.
    ALPNProtocols: ['h2', 'http/1.1'],
  });
  socksProxy = await startMockSocksProxyServer({
    auth: { username: USER, password: PASSWORD },
    fragment: true,
  });
  closers.push(httpsProxy.close, httpProxy.close, socksProxy.close);

  registerHttpHandlerIPC();
  registerWebSocketHandlerIPC();
  registerSseHandlerIPC();
  registerSocketIoHandlerIPC();
  registerMcpHandlerIPC();
  registerGrpcHandlerIPC();
  registerGrpcReflectionIPC();
  registerMqttHandlerIPC();
}, 60_000);

afterAll(async () => {
  stopWebSocketCleanup();
  stopSseCleanup();
  stopSocketIoCleanup();
  stopMcpCleanup();
  await Promise.all(closers.map((close) => close().catch(() => undefined)));
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  emitted.length = 0;
  httpProxy.reset();
  socksProxy.reset();
});

/** One successful exchange per protocol; each returns the service it used. */
const exchanges: Record<string, () => Promise<string>> = {
  async 'HTTP request'() {
    const res = await invoke('http:request', {
      requestId: randomUUID(),
      method: 'GET',
      url: url('https', 'http', '/json'),
    });
    expect(res).toMatchObject({ status: 200 });
    return 'http';
  },
  async SSE() {
    const res = await invoke('sse:connect', {
      connectionId: 'sse',
      url: url('https', 'http', '/stream/sse'),
    });
    expect(res).toMatchObject({ success: true, status: 200 });
    await emittedOn('sse:event:sse');
    return 'http';
  },
  async WebSocket() {
    const res = await invoke('ws:connect', { connectionId: 'ws', url: url('wss', 'ws', '/echo') });
    expect(res).toEqual({ success: true });
    await emittedOn('ws:open:ws');
    await invoke('ws:send', { connectionId: 'ws', message: 'hello', type: 'text' });
    await emittedOn('ws:message:ws');
    await invoke('ws:disconnect', { connectionId: 'ws' });
    return 'ws';
  },
  async 'Socket.IO (polling, then WebSocket)'() {
    const res = await invoke('socketio:connect', {
      connectionId: 'sio',
      url: url('https', 'sio'),
      transports: ['polling', 'websocket'],
      reconnection: false,
    });
    expect(res).toEqual({ success: true });
    await emittedOn('socketio:open:sio');
    await invoke('socketio:disconnect', { connectionId: 'sio' });
    return 'sio';
  },
  async MCP() {
    const res = await invoke('mcp:connect', {
      connectionId: 'mcp',
      url: url('https', 'mcp', '/mcp'),
      transport: 'streamable-http',
    });
    expect(res).toEqual({ success: true });
    await invoke('mcp:disconnect', { connectionId: 'mcp' });
    return 'mcp';
  },
  async 'gRPC call'() {
    const res = await invoke('grpc:request', {
      url: url('grpcs', 'grpc'),
      service: 'edge.v1.EdgeService',
      method: 'get_item',
      methodType: 'unary',
      metadata: {},
      message: { note: 'x' },
      protoContent: EDGE_PROTO,
      wireProtocol: 'grpc',
    });
    expect(res).toMatchObject({ status: 0 });
    return 'grpc';
  },
  async 'gRPC-Web call'() {
    const res = await invoke('grpc:request', {
      url: url('https', 'grpcWeb'),
      service: 'edge.v1.EdgeService',
      method: 'get_item',
      methodType: 'unary',
      metadata: {},
      message: { note: 'x' },
      protoContent: EDGE_PROTO,
      wireProtocol: 'grpc-web',
    });
    expect(res).toMatchObject({ status: 0 });
    return 'grpcWeb';
  },
  async 'MQTT over TLS'() {
    const res = await invoke('mqtt:connect', mqttConnect('mqtts', 'mqtt'));
    expect(res).toEqual({ success: true });
    await emittedOn('mqtt:connected:mqtt');
    await invoke('mqtt:disconnect', { connectionId: 'mqtt' });
    return 'mqtt';
  },
  async 'MQTT over WebSocket'() {
    const res = await invoke('mqtt:connect', mqttConnect('wss', 'mqttWs'));
    expect(res).toEqual({ success: true });
    await emittedOn('mqtt:connected:mqtt');
    await invoke('mqtt:disconnect', { connectionId: 'mqtt' });
    return 'mqttWs';
  },
  async 'Kafka broker'() {
    const connection = kafkaConnection();
    await connection.connect(HOST, ports.mqtt!);
    await connection.close();
    return 'mqtt';
  },
  async 'Kafka Schema Registry'() {
    const client = await createKafkaRegistryClient(
      { url: url('https', 'http') },
      { allowLocalhost: true, allowPrivateIPs: false }
    );
    // Not a registry, so any answer from the server behind the proxy will do.
    await expect(client.listSubjects()).rejects.toThrow(/Schema Registry (responded|returned)/);
    client.close();
    return 'http';
  },
};

function mqttConnect(scheme: string, service: string) {
  return {
    connectionId: 'mqtt',
    brokerUrl: url(scheme, service),
    protocolVersion: 4,
    clientId: 'restura',
    keepalive: 30,
    cleanStart: true,
    autoReconnect: false,
  };
}

function kafkaConnection(): Connection {
  const options = buildClientOptions({
    connectionId: 'kafka',
    clientId: 'restura',
    bootstrapBrokers: [`${HOST}:${ports.mqtt}`],
    auth: { securityProtocol: 'SSL', tls: {} },
  } as Parameters<typeof buildClientOptions>[0]);
  return new Connection('restura', options as ConstructorParameters<typeof Connection>[1]);
}

describe.each<ProxyKind>([
  'http',
  'https',
  'socks5',
  'http with NTLM',
  'https with NTLM',
  'system',
])('through an authenticated %s proxy', (kind) => {
  it.each(Object.keys(exchanges))('%s reaches an mTLS server with a private CA', async (name) => {
    configure(kind);
    const service = await exchanges[name]!();
    expect(tunnelled()).toContain(`${HOST}:${ports[service]}`);
    expect(fronts[service]!.clientNames().at(-1)).toBe('restura-client');
  });
});

describe('a proxy that refuses the credentials', () => {
  it.each(['http', 'socks5'] as const)(
    'is named in every protocol error (%s)',
    async (kind) => {
      configure(kind, { password: 'wrong' });
      const reason =
        kind === 'http' ? /Proxy authentication required \(407\)/ : /SOCKS5 authentication failed/;

      await invoke('ws:connect', { connectionId: 'ws', url: url('wss', 'ws', '/echo') });
      await expect(emittedOn('ws:open:ws')).rejects.toThrow(reason);

      emitted.length = 0;
      await invoke('mqtt:connect', mqttConnect('mqtts', 'mqtt'));
      await expect(emittedOn('mqtt:connected:mqtt')).rejects.toThrow(reason);

      emitted.length = 0;
      await invoke('mqtt:connect', mqttConnect('wss', 'mqttWs'));
      await expect(emittedOn('mqtt:connected:mqtt')).rejects.toThrow(reason);

      const failure = await (async () => kafkaConnection().connect(HOST, ports.mqtt!))().catch(
        (error: unknown) => error
      );
      expect(kafkaErrorMessage(failure)).toMatch(reason);

      const call = await invoke('grpc:request', {
        url: url('grpcs', 'grpc'),
        service: 'edge.v1.EdgeService',
        method: 'get_item',
        methodType: 'unary',
        metadata: {},
        message: {},
        protoContent: EDGE_PROTO,
      });
      expect(call.error).toMatch(reason);
      expect(call.status).toBe(14);

      emitted.length = 0;
      await invoke('sse:connect', { connectionId: 'sse', url: url('https', 'http', '/sse') });
      await expect(emittedOn('sse:open:sse')).rejects.toThrow(reason);
      const mcp = await invoke('mcp:connect', {
        connectionId: randomUUID(),
        transport: 'streamable-http',
        url: url('https', 'mcp', '/mcp'),
      });
      expect(mcp.error).toMatch(reason);
    },
    30_000
  );
});
