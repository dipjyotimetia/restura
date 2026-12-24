// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import * as tls from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ensureCerts } from '../../../echo-local/certs';
import { getExecutionPolicy, setExecutionPolicy } from '../security/execution-policy';
import {
  explainProxiedFetchError,
  explainProxyDial,
  lazyProxyStream,
  openPlainProxyTunnel,
  openProxyTunnel,
  proxiedCreateConnection,
  proxyUri,
} from '../security/proxy-tunnel';

const servers: Server[] = [];
const sockets: Socket[] = [];

/** A proxy that answers the first bytes it receives with `reply`. */
async function proxyAnswering(reply: (socket: Socket, request: string) => void): Promise<number> {
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => {});
    socket.once('data', (chunk) => reply(socket, chunk.toString('latin1')));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}
const open = (port: number, host = 'svc.corp.test', signal?: AbortSignal) =>
  openProxyTunnel({ type: 'http', host: '127.0.0.1', port }, host, 443, signal);

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

describe('openProxyTunnel', () => {
  it('keeps the bytes of a target that speaks before the client', async () => {
    const port = await proxyAnswering((socket) =>
      socket.write('HTTP/1.1 200 OK\r\nVia: corp\r\n\r\nserver-hello')
    );
    const tunnel = await open(port);
    const first = await new Promise((resolve) => tunnel.once('data', resolve));
    expect(String(first)).toBe('server-hello');
    tunnel.destroy();
  });

  it('brackets an IPv6 target and rejects a host that would split the request', async () => {
    let request = '';
    const port = await proxyAnswering((socket, text) => {
      request = text;
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
    });
    (await open(port, '2001:db8::1')).destroy();
    expect(request).toMatch(/^CONNECT \[2001:db8::1\]:443 HTTP\/1\.1\r\nHost: \[2001:db8::1\]:443/);
    await expect(open(port, 'a.test\r\nX: y')).rejects.toThrow(/Invalid proxy target host/);
  });

  it.each([
    [
      'HTTP/1.1 407 No\r\nProxy-Authenticate: Negotiate\r\nProxy-Authenticate: NTLM realm="x"\r\n\r\n',
      /407\) \(it accepts Negotiate, NTLM\).*Check the proxy sign-in method/,
    ],
    ['HTTP/1.1 403 Forbidden\r\n\r\n', /Proxy refused the connection \(HTTP 403/],
    ['SSH-2.0-OpenSSH\r\n\r\n', /did not answer CONNECT with an HTTP response/],
    [`HTTP/1.1 200 OK\r\nX: ${'a'.repeat(200_000)}`, /oversized header/],
  ])('explains the answer %.20s', async (reply, message) => {
    const port = await proxyAnswering((socket) => socket.write(reply));
    await expect(open(port)).rejects.toThrow(message);
    await expect(open(port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('reports a proxy that hangs up, and stops at once when cancelled', async () => {
    const hangsUp = await proxyAnswering((socket) => socket.end());
    await expect(open(hangsUp)).rejects.toThrow(/closed the connection before answering/);
    const silent = await proxyAnswering(() => {});
    const cancel = new AbortController();
    const pending = open(silent, 'svc.corp.test', cancel.signal);
    setTimeout(() => cancel.abort(), 20);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('writes an IPv6 proxy host with brackets', () => {
    expect(proxyUri({ type: 'https', host: '::1', port: 8443 })).toBe('https://[::1]:8443');
  });
});

describe('a target that sends its last bytes and hangs up', () => {
  const SIZE = 1_000_000;
  const HOST = 'svc.corp.test';
  const dir = mkdtempSync(join(tmpdir(), 'restura-tunnel-'));
  const certs = ensureCerts({ dir, domain: HOST });
  rmSync(dir, { recursive: true, force: true });
  const identity = { key: certs.serverKey, cert: certs.serverCert };

  /** A plain or TLS proxy that calls `reply` once a client has spoken. */
  async function listen(reply: (socket: Duplex) => void, secureProxy: boolean): Promise<number> {
    const server = secureProxy ? tls.createServer(identity) : createServer();
    server.on(secureProxy ? 'secureConnection' : 'connection', (socket: Socket) => {
      sockets.push(socket);
      socket.on('error', () => {});
      socket.once('data', () => reply(socket));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as { port: number }).port;
  }

  /** The proxy plays the target too. */
  const proxyPort = (secureTarget: boolean, secureProxy = false) =>
    listen((socket) => {
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
      const target = secureTarget
        ? new tls.TLSSocket(socket, { ...identity, isServer: true })
        : socket;
      target.on('error', () => {});
      target.end(Buffer.alloc(SIZE, 'x'));
    }, secureProxy);

  /** Reads slowly and reports what arrived once the stream has closed by itself. */
  async function drain(stream: Duplex): Promise<number> {
    let received = 0;
    stream.on('data', (chunk: Buffer) => {
      received += chunk.length;
      stream.pause();
      setTimeout(() => stream.resume(), 5);
    });
    await new Promise<void>((resolve, reject) => {
      stream.once('close', resolve);
      stream.once('error', reject);
    });
    return received;
  }

  it.each([false, true])('is read to the end, then closes (TLS: %s)', async (secure) => {
    const port = await proxyPort(secure);
    const stream = lazyProxyStream(
      { type: 'http', host: '127.0.0.1', port },
      { host: HOST, port: 443, secure },
      { ca: certs.caPem }
    );
    expect(await drain(stream)).toBe(SIZE);
  });

  it.each([false, true])('also when a library adds the TLS (%s), via https', async (layered) => {
    const port = await proxyPort(layered, true);
    setExecutionPolicy({
      ...getExecutionPolicy(),
      certificates: {
        clientCertificates: [],
        caCertificates: [],
        caCert: { pem: certs.caPem.toString() },
      },
    });
    const tunnel = await openPlainProxyTunnel(
      layered,
      { type: 'https', host: 'localhost', port },
      HOST,
      9093
    );
    const stream = layered
      ? tls.connect({ socket: tunnel, ca: certs.caPem, servername: HOST })
      : tunnel;
    expect(await drain(stream)).toBe(SIZE);
  });
});

describe('explainProxiedFetchError', () => {
  it('never gives an empty reason', () => {
    const dial = new Error('connect ECONNREFUSED ::1:3128');
    const failed = new TypeError('fetch failed', { cause: new AggregateError([dial], '') });
    expect(explainProxiedFetchError(failed)).toBe(dial);
    const bare = new TypeError('fetch failed');
    expect(explainProxiedFetchError(bare)).toBe(bare);
  });
});

describe('a proxy that cannot be reached', () => {
  const unreachable = { host: '127.0.0.1', port: 1 };

  it.each(['http', 'socks5'] as const)('is named for a %s tunnel', async (type) => {
    await expect(
      openProxyTunnel({ type, ...unreachable }, 'svc.corp.test', 443)
    ).rejects.toMatchObject({
      message: expect.stringMatching(/^Could not reach the proxy 127\.0\.0\.1:1: .*ECONNREFUSED/),
      code: 'ECONNREFUSED',
    });
  });

  it('leaves every other failure as it is', () => {
    const expired = Object.assign(new Error('certificate has expired'), {
      code: 'CERT_HAS_EXPIRED',
    });
    expect(explainProxyDial(expired, unreachable)).toBe(expired);
  });
});

describe('proxiedCreateConnection', () => {
  it.each([
    ['target', 'HTTP/1.1 200 OK\r\n\r\n', /handshake has timed out/],
    ['proxy', '', /Connecting through the proxy timed out after 200ms/],
  ])('lets a request time out on a %s that never answers', async (_who, answer, message) => {
    const port = await proxyAnswering((socket) => socket.write(answer));
    const ws = new WebSocket('ws://svc.corp.test/', {
      handshakeTimeout: 200,
      createConnection: proxiedCreateConnection(
        { type: 'http', host: '127.0.0.1', port },
        { host: 'svc.corp.test', port: 80, secure: false }
      ) as never,
    });
    const error = await new Promise<Error>((resolve) => ws.once('error', resolve));
    expect(error.message).toMatch(message);
  });
});
