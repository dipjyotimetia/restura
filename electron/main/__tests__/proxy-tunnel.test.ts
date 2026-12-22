// @vitest-environment node
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { openProxyTunnel, proxyUri } from '../security/proxy-tunnel';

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
      /407\) \(it accepts Negotiate, NTLM\).*only Basic is supported/,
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
