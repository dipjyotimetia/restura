// @vitest-environment node
//
// The CLI's proxy plumbing on the wire: `HTTP(S)_PROXY` routing, CONNECT tunnels
// for sockets undici does not open, and HTTP/2 through a proxy.
import { mkdtempSync, rmSync } from 'node:fs';
import * as nodeHttp from 'node:http';
import * as https from 'node:https';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  envProxyAgent,
  envProxyConfigured,
  envProxyDispatcher,
  explicitProxy,
  proxiedConnection,
  proxyTlsOptions,
} from '../../cli/src/runner/envProxy';
import { h2UndiciFetcher } from '../../cli/src/runner/undiciFetcher';
import { type MockGrpcServerHandle, startMockGrpcServer } from '../../e2e/mocks/grpcServer';
import { type MockHttpServerHandle, startMockHttpServer } from '../../e2e/mocks/httpServer';
import { NTLM_FIXTURE } from '../../e2e/mocks/ntlmRoute';
import { type MockProxyServerHandle, startMockProxyServer } from '../../e2e/mocks/proxyServer';
import { startTlsFront, type TlsFrontHandle } from '../../e2e/mocks/tlsFront';
import { ensureCerts } from '../../echo-local/certs';

const HOST = 'svc.corp.test';
let ca: string;
let http: MockHttpServerHandle;
let grpc: MockGrpcServerHandle;
let httpsFront: TlsFrontHandle;
let h2Front: TlsFrontHandle;
let proxy: MockProxyServerHandle;
let secureProxy: TlsFrontHandle;

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'restura-env-proxy-'));
  const certs = ensureCerts({ dir, domain: HOST });
  rmSync(dir, { recursive: true, force: true });
  ca = certs.caPem.toString();
  const identity = { key: certs.serverKey, cert: certs.serverCert };
  http = await startMockHttpServer();
  grpc = await startMockGrpcServer();
  httpsFront = await startTlsFront(http.port, identity);
  h2Front = await startTlsFront(Number(new URL(grpc.h2cUrl).port), {
    ...identity,
    ALPNProtocols: ['h2'],
  });
  proxy = await startMockProxyServer();
  secureProxy = await startTlsFront(proxy.port, identity);
});
afterAll(() =>
  Promise.all([httpsFront, h2Front, secureProxy, proxy, http, grpc].map((server) => server.close()))
);
beforeEach(() => {
  proxy.reset();
  proxy.setBasicAuth('corp', 's3cret');
  for (const name of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY'])
    vi.stubEnv(name, '');
  vi.stubEnv('no_proxy', '');
  return () => vi.unstubAllEnvs();
});

const proxyUrl = (scheme = 'http', user = 'corp:s3cret') =>
  `${scheme}://${user}@127.0.0.1:${scheme === 'https' ? secureProxy.port : proxy.port}`;

/** Ask for NTLM, on the proxy's side and ours. */
function useNtlm(scheme = 'http'): string {
  proxy.requireNtlm();
  vi.stubEnv('RESTURA_PROXY_AUTH', 'ntlm');
  const login = [`${NTLM_FIXTURE.domain}\\${NTLM_FIXTURE.username}`, NTLM_FIXTURE.password];
  return proxyUrl(scheme, login.map(encodeURIComponent).join(':'));
}

describe('envProxyDispatcher', () => {
  const status = async (url: string) => {
    const dispatcher = envProxyDispatcher({ ca });
    try {
      const { origin, pathname } = new URL(url);
      const res = await dispatcher.request({ origin, path: pathname, method: 'GET' });
      await res.body.dump();
      return res.statusCode;
    } finally {
      await dispatcher.close();
    }
  };

  it.each(['http', 'https'])('routes each scheme to its variable (%s proxy)', async (scheme) => {
    expect(envProxyConfigured()).toBe(false);
    vi.stubEnv('HTTPS_PROXY', proxyUrl(scheme));
    expect(envProxyConfigured()).toBe(true);
    expect(await status(`https://${HOST}:${httpsFront.port}/json`)).toBe(200);
    expect(proxy.connectHosts()).toEqual([`${HOST}:${httpsFront.port}`]);
  });

  it.each(['http', 'https'])('signs in with NTLM (%s proxy)', async (scheme) => {
    const url = useNtlm(scheme);
    vi.stubEnv('HTTPS_PROXY', url);
    vi.stubEnv('HTTP_PROXY', url);
    expect(await status(`https://${HOST}:${httpsFront.port}/json`)).toBe(200);
    expect(await status(`http://${HOST}:${http.port}/json`)).toBe(200);
    expect(proxy.connectHosts()).toEqual([httpsFront, http].map(({ port }) => `${HOST}:${port}`));
  });

  it('dials loopback, and a scheme without a variable, directly', async () => {
    vi.stubEnv('HTTP_PROXY', proxyUrl());
    expect(await status(`http://127.0.0.1:${http.port}/json`)).toBe(200);
    expect(proxy.connectCount() + proxy.forwardCount()).toBe(0);
    vi.stubEnv('HTTP_PROXY', '');
    vi.stubEnv('HTTPS_PROXY', proxyUrl());
    await expect(status(`http://${HOST}:${http.port}/json`)).rejects.toThrow(/ENOTFOUND|EAI_AGAIN/);
  });

  it('gives a SOCKS proxy no TLS options, and can be destroyed', async () => {
    vi.stubEnv('HTTPS_PROXY', 'socks5://127.0.0.1:1');
    vi.stubEnv('HTTP_PROXY', proxyUrl());
    await expect(status(`https://${HOST}/`)).rejects.toThrow(/ECONNREFUSED/);
    await envProxyDispatcher({}).destroy();
  });

  it('adds the custom CA to the default roots for the proxy itself', () => {
    expect(proxyTlsOptions(ca).ca?.at(-1)).toBe(ca);
    expect(proxyTlsOptions(undefined)).toEqual({});
  });
});

describe('envProxyAgent', () => {
  const fetchJson = (url: string) =>
    new Promise<number | undefined>((resolve, reject) => {
      const secure = url.startsWith('https:');
      const agent = envProxyAgent(secure ? 'https:' : 'http:');
      (secure ? https : nodeHttp)
        .get(url, { agent, ca } as https.RequestOptions, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on('error', reject);
    });

  it('tunnels to a remote host, and dials this machine directly', async () => {
    vi.stubEnv('HTTP_PROXY', proxyUrl());
    expect(await fetchJson(`http://${HOST}:${http.port}/json`)).toBe(200);
    expect(await fetchJson(`http://127.0.0.1:${http.port}/json`)).toBe(200);
    expect(await fetchJson(`https://localhost:${httpsFront.port}/json`)).toBe(200);
    expect(proxy.connectHosts()).toEqual([`${HOST}:${http.port}`]);
  });

  it('refuses a SOCKS variable', async () => {
    vi.stubEnv('HTTPS_PROXY', 'socks5://127.0.0.1:1');
    await expect(fetchJson(`https://${HOST}/`)).rejects.toThrow(/Unsupported proxy scheme/);
  });
});

describe('proxiedConnection', () => {
  const connect = (via: string, target: string, timeout?: number) =>
    new Promise<Socket>((resolve, reject) => {
      const open = proxiedConnection(explicitProxy(via), new URL(target), { ca }, 2_000);
      const answer = (error: Error | null, socket?: unknown) =>
        error ? reject(error) : resolve(socket as Socket);
      (open as unknown as (o: { timeout?: number }, cb: typeof answer) => void)(
        timeout === undefined ? {} : { timeout },
        answer
      );
    });

  it.each([
    ['http', () => `wss://${HOST}:${httpsFront.port}`],
    ['https', () => `ws://${HOST}:${http.port}`],
  ])('opens a tunnel through an %s proxy', async (scheme, target) => {
    const socket = await connect(proxyUrl(scheme), target(), 1_234);
    expect(socket.timeout).toBe(1_234);
    const reply = new Promise((resolve) => socket.once('data', (chunk) => resolve(String(chunk))));
    socket.write(`GET /json HTTP/1.1\r\nHost: ${HOST}\r\nConnection: close\r\n\r\n`);
    expect(await reply).toMatch(/^HTTP\/1\.1 200/);
    socket.destroy();
  });

  it('names a refused sign-in, a missing one and an unreachable proxy', async () => {
    const target = `ws://${HOST}:${http.port}`;
    await expect(connect(proxyUrl('http', 'corp:wrong'), target)).rejects.toThrow(/407/);
    await expect(connect(`http://127.0.0.1:${proxy.port}`, `ws://${HOST}`)).rejects.toThrow(/407/);
    await expect(connect('http://127.0.0.1:1', `wss://${HOST}`)).rejects.toThrow(/ECONNREFUSED/);
  });

  it('refuses a --proxy that is not an HTTP(S) URL', () => {
    expect(() => explicitProxy('http://')).toThrow('--proxy is not a valid proxy URL');
    expect(() => explicitProxy('socks5://p:1')).toThrow(/Unsupported proxy scheme/);
  });
});

describe('h2UndiciFetcher', () => {
  const call = (send: ReturnType<typeof h2UndiciFetcher>, url: string) =>
    send({
      url: `${url}/edge.v1.EdgeService/GetItem`,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'connect-protocol-version': '1' },
      body: '{}',
      signal: AbortSignal.timeout(10_000),
    }).then((res) => res.status);

  it('speaks HTTP/2 directly, through --proxy and through HTTPS_PROXY', async () => {
    const tls = { ca };
    const target = `https://${HOST}:${h2Front.port}`;
    expect(await call(h2UndiciFetcher(true, false), grpc.h2cUrl)).toBeLessThan(500);
    const viaFlag = h2UndiciFetcher(false, false, tls, proxyUrl('https'));
    expect(await call(viaFlag, target)).toBeLessThan(500);
    expect(h2UndiciFetcher(false, false, tls, proxyUrl('https'))).toBe(viaFlag);
    vi.stubEnv('HTTPS_PROXY', proxyUrl());
    expect(await call(h2UndiciFetcher(false, false, tls), target)).toBeLessThan(500);
    expect(await call(h2UndiciFetcher(false, false, tls, useNtlm()), target)).toBeLessThan(500);
    expect(proxy.connectHosts()).toEqual(Array(3).fill(new URL(target).host));
  });

  it('refuses a SOCKS variable by name', async () => {
    vi.stubEnv('HTTPS_PROXY', 'socks5://127.0.0.1:1');
    await expect(call(h2UndiciFetcher(false, false, { ca }), `https://${HOST}`)).rejects.toThrow(
      /Unsupported proxy scheme/
    );
  });
});
