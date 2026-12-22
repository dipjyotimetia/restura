// @vitest-environment node
import { createServer, type Server, type Socket, connect as tcp } from 'node:net';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindLocalhost, closeServer } from '../../e2e/utils/serverHelpers';
import {
  basicProxyAuth,
  connectRefusal,
  connectThroughHttpProxy,
  KERBEROS_UNAVAILABLE,
  type KerberosModule,
  kerberosProxyAuth,
  ntlmProxyAuth,
  openHttpProxyTunnel,
  type ProxyAuthenticator,
  proxyTunnelConnector,
} from './proxy-connect';

const servers: Server[] = [];
const sockets: Socket[] = [];

/** A proxy that sends `replies` in turn, one per request it receives. */
async function proxy(...replies: string[]) {
  const requests: string[] = [];
  const connections: Socket[] = [];
  const server = createServer((socket) => {
    connections.push(socket);
    sockets.push(socket);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      requests.push(chunk.toString('latin1'));
      const reply = replies.shift();
      if (reply) socket.write(reply);
    });
  });
  servers.push(server);
  const port = await bindLocalhost(server);
  const dial = (): Socket => {
    const socket = tcp({ host: '127.0.0.1', port });
    sockets.push(socket);
    return socket;
  };
  const credentials = () =>
    requests.map((request) => /^Proxy-Authorization: (.*)\r$/m.exec(request)?.[1]);
  return { port, dial, requests, credentials, connections };
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => closeServer(server)));
});

const OK = 'HTTP/1.1 200 Connection established\r\n\r\n';
const challenge = (value: string, rest = 'Content-Length: 0\r\n\r\n') =>
  `HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: ${value}\r\n${rest}`;

function kerberos(...tokens: string[]) {
  const step = vi.fn(async (_challenge: string) => tokens.shift() ?? '');
  const initializeClient = vi.fn(async (_service: string, _options: { mechOID: number }) => ({
    step,
  }));
  return { module: { initializeClient } satisfies KerberosModule, step, initializeClient };
}

describe('sign-in', () => {
  it('sends Basic credentials at once', async () => {
    const p = await proxy(OK);
    await connectThroughHttpProxy(p.dial(), 'a.test:443', { auth: basicProxyAuth('u', 'p:ä') });
    expect(p.credentials()).toEqual([`Basic ${Buffer.from('u:p:ä').toString('base64')}`]);
  });

  it.each([
    ['a sized page', 'Content-Length: 5\r\n\r\nlogin'],
    ['a chunked page', 'Transfer-Encoding: chunked\r\n\r\n5\r\nlogin\r\n0\r\n\r\n'],
    ['no page', '\r\n'],
  ])('finishes Kerberos on one connection after %s', async (_name, rest) => {
    const p = await proxy(challenge('Negotiate c2VydmVy', rest), `${OK}hello`);
    const { module, step, initializeClient } = kerberos('Zmlyc3Q=', 'c2Vjb25k');
    const socket = p.dial();
    await connectThroughHttpProxy(socket, 'a.test:443', {
      auth: kerberosProxyAuth(() => module, 'proxy.corp', 'linux'),
    });
    expect(p.credentials()).toEqual(['Negotiate Zmlyc3Q=', 'Negotiate c2Vjb25k']);
    expect(step.mock.calls).toEqual([[''], ['c2VydmVy']]);
    expect(initializeClient.mock.calls).toEqual([['HTTP@proxy.corp', { mechOID: 6 }]]);
    expect(p.connections).toHaveLength(1);
    // Bytes the target sent first are still there.
    const first = await new Promise((resolve) => socket.once('data', resolve));
    expect(String(first)).toBe('hello');
  });

  it('names the service the Windows way there', async () => {
    const { module, initializeClient } = kerberos('dG9rZW4=');
    await kerberosProxyAuth(() => module, 'proxy.corp', 'win32').first();
    expect(initializeClient).toHaveBeenCalledWith('HTTP/proxy.corp', { mechOID: 6 });
  });

  it('says when the Kerberos module or a ticket is missing', async () => {
    const missing = kerberosProxyAuth(() => Promise.reject(new Error('no such module')), 'p.corp');
    await expect(missing.first()).rejects.toThrow(KERBEROS_UNAVAILABLE);
    for (const cause of [
      new Error('No credentials were supplied'),
      'No credentials were supplied',
    ]) {
      const noTicket = kerberosProxyAuth(
        () => ({ initializeClient: () => Promise.reject(cause) }),
        'p.corp'
      );
      await expect(noTicket.first()).rejects.toThrow(
        'Kerberos sign-in to the proxy p.corp failed: No credentials were supplied'
      );
    }
  });

  it('refuses an NTLM challenge it cannot read', async () => {
    const p = await proxy(challenge('NTLM bm90IG50bG0='));
    await expect(
      connectThroughHttpProxy(p.dial(), 'a.test:443', { auth: ntlmProxyAuth('D\\u', 'p') })
    ).rejects.toThrow();
  });

  it('stops when the proxy keeps challenging', async () => {
    const p = await proxy(...Array.from({ length: 9 }, () => challenge('Negotiate YQ==')));
    const auth: ProxyAuthenticator = {
      first: () => 'Negotiate YQ==',
      next: () => 'Negotiate YQ==',
    };
    await expect(connectThroughHttpProxy(p.dial(), 'a.test:443', { auth })).rejects.toThrow(
      /did not accept the sign-in/
    );
    expect(p.requests).toHaveLength(5);
  });
});

describe('a proxy that misbehaves', () => {
  const auth: ProxyAuthenticator = { first: () => 'NTLM YQ==', next: () => 'NTLM Yg==' };

  it.each([
    [challenge('NTLM YQ==', 'Connection: close\r\n\r\n'), /closed the connection during the NTLM/],
    [challenge('NTLM YQ==', 'Content-Length: 99999999\r\n\r\n'), /malformed answer/],
    [challenge('NTLM YQ==', 'Content-Length: x\r\n\r\n'), /malformed answer/],
    [challenge('NTLM YQ==', 'Transfer-Encoding: chunked\r\n\r\nzz\r\n'), /malformed answer/],
    [
      challenge('NTLM YQ==', `Transfer-Encoding: chunked\r\n\r\n${'1'.repeat(70_000)}`),
      /malformed answer/,
    ],
    [challenge('NTLM'), /did not accept the sign-in/],
    ['HTTP/1.1 502 Bad Gateway\r\n\r\n', /Proxy refused the connection \(HTTP 502/],
  ])('is reported: %.60s', async (reply, message) => {
    const p = await proxy(reply);
    const socket = p.dial();
    await expect(connectThroughHttpProxy(socket, 'a.test:443', { auth })).rejects.toThrow(message);
    expect(socket.destroyed).toBe(true);
  });

  it('is given up on after the timeout and on abort', async () => {
    const p = await proxy();
    await expect(
      connectThroughHttpProxy(p.dial(), 'a.test:443', { timeoutMs: 50 })
    ).rejects.toThrow('Proxy did not answer within 50ms');

    const controller = new AbortController();
    const waiting = connectThroughHttpProxy(p.dial(), 'a.test:443', { signal: controller.signal });
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    await expect(
      connectThroughHttpProxy(p.dial(), 'a.test:443', { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('is reported when it hangs up', async () => {
    const p = await proxy();
    const closing = connectThroughHttpProxy(p.dial(), 'a.test:443');
    await vi.waitFor(() => expect(p.requests).toHaveLength(1));
    for (const connection of p.connections) connection.destroy();
    await expect(closing).rejects.toThrow(/closed the connection|ECONNRESET/);
  });
});

describe('connectRefusal', () => {
  it('lists what the proxy accepts', () => {
    const head =
      'Proxy-Authenticate: NTLM\r\nproxy-authenticate: Negotiate\r\nProxy-Authenticate: NTLM';
    expect(connectRefusal('407', head).message).toBe(
      'Proxy authentication required (407) (it accepts NTLM, Negotiate). Check the proxy sign-in method, user name and password.'
    );
  });
});

describe('openHttpProxyTunnel', () => {
  const dialers = (tls = vi.fn()) => ({
    tcp: (options: Record<string, unknown>) => {
      const socket = tcp({ host: String(options.host), port: Number(options.port) });
      sockets.push(socket);
      return socket as Duplex;
    },
    tls,
    loadKerberos: () => kerberos('dG9rZW4=').module,
  });
  const endpoint = (port: number) => ({ type: 'http' as const, host: '127.0.0.1', port });

  it('signs in with the method the endpoint names', async () => {
    const p = await proxy(OK, OK, OK);
    for (const auth of [
      undefined,
      { username: 'u', password: 'p' },
      { username: '', password: '', scheme: 'negotiate' as const },
    ]) {
      await openHttpProxyTunnel(
        dialers(),
        { ...endpoint(p.port), ...(auth ? { auth } : {}) },
        { hostname: '[2001:db8::1]', port: 9092 },
        { timeoutMs: 1_000, signal: new AbortController().signal }
      );
    }
    expect(p.requests[0]).toMatch(/^CONNECT \[2001:db8::1\]:9092 /);
    expect(p.credentials()).toEqual([undefined, 'Basic dTpw', 'Negotiate dG9rZW4=']);
  });

  it('dials an https proxy with TLS, by name only when it has one', async () => {
    const p = await proxy(OK, OK);
    const tls = vi.fn((_options: Record<string, unknown>) => p.dial());
    for (const host of ['proxy.corp', '[::1]']) {
      await openHttpProxyTunnel(
        dialers(tls),
        { type: 'https', host, port: 1 },
        { hostname: 'a.test', port: 443 },
        { proxyConnect: { ca: 'CA' } }
      );
    }
    expect(tls.mock.calls[0]![0]).toMatchObject({ servername: 'proxy.corp', ca: 'CA' });
    expect(tls.mock.calls[1]![0]).toMatchObject({ host: '::1' });
    expect(tls.mock.calls[1]![0]).not.toHaveProperty('servername');
  });

  it('closes a target that stalls in the TLS handshake', async () => {
    const p = await proxy(OK);
    const stalled = p.dial();
    const opened = new Promise((resolve, reject) =>
      proxyTunnelConnector(
        dialers(() => stalled),
        endpoint(p.port),
        { timeoutMs: 100 }
      )({ hostname: 'a.test', port: '', protocol: 'https:' }, (error, socket) =>
        error ? reject(error) : resolve(socket)
      )
    );
    await expect(opened).rejects.toThrow(/TLS handshake through the proxy timed out/);
    expect(stalled.destroyed).toBe(true);
  });

  it('gives undici a socket, or the reason there is none', async () => {
    const p = await proxy(OK, OK, 'HTTP/1.1 403 Forbidden\r\n\r\n', OK);
    const failing = vi.fn(() => {
      const socket = p.dial();
      socket.once('connect', () => socket.destroy(new Error('certificate has expired')));
      return socket;
    });
    const open = (h2: boolean, protocol = 'http:') =>
      new Promise<Duplex & { alpnProtocol?: string }>((resolve, reject) =>
        proxyTunnelConnector(dialers(failing), endpoint(p.port), { h2 })(
          { hostname: 'a.test', port: '', protocol },
          (error, socket) => (error ? reject(error) : resolve(socket!))
        )
      );
    expect((await open(false)).alpnProtocol).toBe('http/1.1');
    expect((await open(true)).alpnProtocol).toBe('h2');
    expect(p.requests[0]).toMatch(/^CONNECT a\.test:80 /);
    await expect(open(false)).rejects.toThrow(/HTTP 403/);
    await expect(open(true, 'https:')).rejects.toThrow('certificate has expired');
    expect(failing).toHaveBeenCalledWith(
      expect.objectContaining({ ALPNProtocols: ['h2', 'http/1.1'], servername: 'a.test' })
    );
  });
});
