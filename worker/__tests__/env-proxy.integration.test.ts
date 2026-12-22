// @vitest-environment node
//
// Self-host behind a company proxy, on the wire: HTTPS and WebSocket upstreams
// signed by a private CA, by a name only the proxy can resolve, through an
// authenticated `HTTPS_PROXY`.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tls from 'node:tls';
import type { Context } from 'hono';
import type { WSEvents } from 'hono/ws';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type MockHttpServerHandle, startMockHttpServer } from '../../e2e/mocks/httpServer';
import { NTLM_FIXTURE } from '../../e2e/mocks/ntlmRoute';
import { type MockProxyServerHandle, startMockProxyServer } from '../../e2e/mocks/proxyServer';
import { startMockSocksProxyServer } from '../../e2e/mocks/socksProxyServer';
import { startTlsFront, type TlsFrontHandle } from '../../e2e/mocks/tlsFront';
import { startMockWsServer } from '../../e2e/mocks/wsServer';
import { ensureCerts } from '../../echo-local/certs';
import { createNodeWebsocketHandler } from '../handlers/websocket-node';
import { wsTicket } from '../handlers/ws-ticket';
import { createNodeGuardedFetch } from '../shared/guarded-fetch-node';

const HOST = 'svc.corp.test';
const defaultCAs = tls.getCACertificates('default');
const closers: Array<() => Promise<unknown>> = [];
let dir: string;
let ca: string;
let http: MockHttpServerHandle;
let httpsFront: TlsFrontHandle;
let wsFront: TlsFrontHandle;
let proxy: MockProxyServerHandle;
let secureProxy: TlsFrontHandle;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'restura-selfhost-'));
  const certs = ensureCerts({ dir, domain: HOST });
  ca = certs.caPem.toString();
  const identity = { key: certs.serverKey, cert: certs.serverCert };
  http = await startMockHttpServer();
  const ws = await startMockWsServer();
  httpsFront = await startTlsFront(http.port, identity);
  wsFront = await startTlsFront(ws.port, identity);
  proxy = await startMockProxyServer();
  secureProxy = await startTlsFront(proxy.port, identity);
  closers.push(httpsFront.close, wsFront.close, secureProxy.close, proxy.close, ws.close);
  closers.push(http.close);
});

afterAll(async () => {
  tls.setDefaultCACertificates(defaultCAs);
  await Promise.all(closers.map((close) => close().catch(() => undefined)));
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  // What NODE_EXTRA_CA_CERTS does at startup.
  tls.setDefaultCACertificates([...defaultCAs, ca]);
  proxy.reset();
  proxy.setBasicAuth('corp', 's3cret');
});
afterEach(() => vi.unstubAllEnvs());

const NTLM_USER_INFO = [`${NTLM_FIXTURE.domain}\\${NTLM_FIXTURE.username}`, NTLM_FIXTURE.password]
  .map(encodeURIComponent)
  .join(':');

function useProxy(kind: string, userInfo = 'corp:s3cret'): void {
  const [scheme, method] = kind.split(' with ');
  if (method) {
    vi.stubEnv('RESTURA_PROXY_AUTH', method);
    proxy.requireNtlm();
  }
  const port = scheme === 'https' ? secureProxy.port : proxy.port;
  const url = `${scheme}://${method ? NTLM_USER_INFO : userInfo}@127.0.0.1:${port}`;
  vi.stubEnv('HTTPS_PROXY', url);
  vi.stubEnv('HTTP_PROXY', url);
}

/** Drive the relay as `@hono/node-ws` does: mint a ticket, then open the client side. */
async function relay(target: string, message: string) {
  const env = { ENVIRONMENT: 'development', DEV_BYPASS_AUTH: 'true' };
  const minted = await wsTicket({
    req: {
      raw: new Request('http://x/api/ws-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
      }),
    },
    env,
    json: (data: unknown) => Response.json(data),
  } as unknown as Context);
  const { ticket } = (await minted.json()) as { ticket: string };
  let events: WSEvents | undefined;
  const upgrade = (createEvents: (c: unknown) => WSEvents) => {
    events = createEvents({ req: { query: () => ticket }, env });
    return () => undefined;
  };
  createNodeWebsocketHandler(upgrade as never);
  const client = { send: vi.fn(), close: vi.fn() };
  const opened = events?.onOpen?.(new Event('open'), client as never);
  events?.onMessage?.({ data: message } as never, client as never);
  await opened;
  return {
    client,
    end: () => events?.onClose?.({ code: 1000, reason: '' } as never, client as never),
  };
}

describe.each(['http', 'https', 'http with ntlm', 'https with ntlm'])(
  'self-host through an authenticated %s proxy',
  (kind) => {
    it('fetches an HTTPS upstream only the proxy can resolve', async () => {
      useProxy(kind);
      const nodeFetch = createNodeGuardedFetch({ envProxy: true });
      const res = await nodeFetch(`https://${HOST}:${httpsFront.port}/json`, {}, {});
      expect(res.status).toBe(200);
      expect(proxy.connectHosts()).toEqual([`${HOST}:${httpsFront.port}`]);
    });

    it('relays a WebSocket to an upstream only the proxy can resolve', async () => {
      useProxy(kind);
      const { client, end } = await relay(`wss://${HOST}:${wsFront.port}/echo`, 'hello');
      await vi.waitFor(() => expect(client.send).toHaveBeenCalled(), { timeout: 4_000 });
      expect(proxy.connectHosts()).toEqual([`${HOST}:${wsFront.port}`]);
      end();
    });

    it('says the proxy refused the credentials', async () => {
      useProxy(kind.split(' ')[0]!, 'corp:wrong');
      const nodeFetch = createNodeGuardedFetch({ envProxy: true });
      await expect(nodeFetch(`https://${HOST}:${httpsFront.port}/`, {}, {})).rejects.toThrow(/407/);
      const { client } = await relay(`wss://${HOST}:${wsFront.port}/echo`, 'x');
      await vi.waitFor(() =>
        expect(client.close).toHaveBeenCalledWith(1011, expect.stringContaining('407'))
      );
    });
  }
);

describe('self-host with a proxy that is down', () => {
  it('does not tell the browser where the proxy is', async () => {
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:1');
    vi.stubEnv('https_proxy', '');
    const { client } = await relay(`wss://${HOST}:${wsFront.port}/echo`, 'x');
    await vi.waitFor(() => expect(client.close).toHaveBeenCalledWith(1011, 'Upstream error'));
  });
});

describe('self-host with a SOCKS proxy variable', () => {
  it('fetches through it, and says WebSocket cannot', async () => {
    const socks = await startMockSocksProxyServer();
    closers.push(socks.close);
    vi.stubEnv('HTTPS_PROXY', `socks5://127.0.0.1:${socks.port}`);
    vi.stubEnv('https_proxy', '');
    const nodeFetch = createNodeGuardedFetch({ envProxy: true });
    const res = await nodeFetch(`https://${HOST}:${httpsFront.port}/json`, {}, {});
    expect(res.status).toBe(200);
    expect(socks.connectHosts()).toEqual([`${HOST}:${httpsFront.port}`]);
    await expect(
      nodeFetch(`https://${HOST}:${httpsFront.port}/json`, {}, { http2: true })
    ).rejects.toThrow(/^Unsupported proxy scheme "socks5:"/);
    const { client } = await relay(`wss://${HOST}:${wsFront.port}/echo`, 'x');
    expect(client.close).toHaveBeenCalledWith(
      1008,
      expect.stringMatching(/^Unsupported proxy scheme "socks5:"/)
    );
  });
});

describe('self-host without the proxy', () => {
  it('names an untrusted certificate instead of "fetch failed"', async () => {
    tls.setDefaultCACertificates(defaultCAs);
    const nodeFetch = createNodeGuardedFetch();
    await expect(
      nodeFetch(`https://localhost:${httpsFront.port}/`, {}, { allowLocalhost: true })
    ).rejects.toThrow(/certificate/);
  });

  it('still refuses a name that nothing resolves', async () => {
    await expect(createNodeGuardedFetch()(`https://${HOST}/`, {}, {})).rejects.toThrow(
      /DNS lookup failed/
    );
  });

  it('dials this machine directly although a proxy is set', async () => {
    useProxy('http');
    const nodeFetch = createNodeGuardedFetch({ envProxy: true });
    const res = await nodeFetch(`http://127.0.0.1:${http.port}/json`, {}, { allowLocalhost: true });
    expect(res.status).toBe(200);
    expect(proxy.connectCount() + proxy.forwardCount()).toBe(0);
  });

  it('checks a literal address although the proxy would resolve names', async () => {
    useProxy('http');
    const nodeFetch = createNodeGuardedFetch({ envProxy: true });
    await expect(nodeFetch('https://10.0.0.1/', {}, {})).rejects.toThrow(/private/i);
  });
});
