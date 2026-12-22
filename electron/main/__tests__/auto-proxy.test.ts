// @vitest-environment node
import { createServer, type Server } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindLocalhost, closeServer } from '../../../e2e/utils/serverHelpers';
import { type findAutoProxy as findAutoProxyFn, parsePacResult } from '../security/auto-proxy';

const chromium = vi.hoisted(() => ({
  setProxy: vi.fn(async (_config: { mode: string; pacScript?: string }) => {}),
  resolveProxy: vi.fn(async (_url: string) => 'DIRECT'),
  fetch: vi.fn(async (_url: string, _init?: RequestInit) => new Response('')),
}));
vi.mock('electron', () => ({ session: { fromPartition: () => chromium } }));

type AutoProxy = { findAutoProxy: typeof findAutoProxyFn };

const PAC = 'function FindProxyForURL(url, host) { return "PROXY proxy.corp:8080"; }';
const PAC_URL = 'http://wpad.corp/proxy.pac';
const target = new URL('https://api.example.com/v1?secret=1');
const servers: Server[] = [];

async function listening(): Promise<number> {
  const server = createServer((socket) => socket.end());
  servers.push(server);
  return bindLocalhost(server);
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  const port = await bindLocalhost(server);
  await closeServer(server);
  return port;
}

let findAutoProxy: AutoProxy['findAutoProxy'];

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  chromium.resolveProxy.mockResolvedValue('PROXY proxy.corp:8080');
  chromium.fetch.mockImplementation(async () => new Response(PAC));
  // A fresh module: it remembers the PAC file and which proxies answered.
  ({ findAutoProxy } = await import('../security/auto-proxy.js'));
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((server) => closeServer(server)));
});

describe('parsePacResult', () => {
  it.each([
    ['DIRECT', ['direct']],
    [
      'PROXY a:8080; HTTPS b; SOCKS5 [::1]:1081 ;DIRECT',
      [
        { type: 'http', host: 'a', port: 8080 },
        { type: 'https', host: 'b', port: 443 },
        { type: 'socks5', host: '[::1]', port: 1081 },
        'direct',
      ],
    ],
    [
      'SOCKS a; proxy b',
      [
        { type: 'socks4', host: 'a', port: 1080 },
        { type: 'http', host: 'b', port: 80 },
      ],
    ],
    ['QUIC a:443; PROXY', []],
  ])('reads %s', (answer, expected) => {
    expect(parsePacResult(answer)).toEqual(expected);
  });
});

describe('findAutoProxy', () => {
  it("uses the computer's setting, and asks about the host only", async () => {
    const found = await findAutoProxy({ type: 'system' }, target);
    expect(found).toEqual({ type: 'http', host: 'proxy.corp', port: 8080 });
    expect(chromium.setProxy).toHaveBeenCalledWith({ mode: 'system' });
    expect(chromium.resolveProxy).toHaveBeenCalledWith('https://api.example.com/');
  });

  it.each([
    ['http://a.example.com:81/x', 'http://a.example.com:81/'],
    ['wss://a.example.com/x', 'https://a.example.com/'],
    ['mqtts://a.example.com:8883', 'https://a.example.com:8883/'],
  ])('asks about %s as %s', async (url, asked) => {
    await findAutoProxy({ type: 'system' }, new URL(url));
    expect(chromium.resolveProxy).toHaveBeenCalledWith(asked);
  });

  it.each(['http://localhost:3000', 'http://127.0.0.1', 'http://[::1]:80'])(
    'never sends %s to a proxy',
    async (url) => {
      expect(await findAutoProxy({ type: 'system' }, new URL(url))).toBeUndefined();
      expect(chromium.resolveProxy).not.toHaveBeenCalled();
    }
  );

  it('goes direct only when the rules say so', async () => {
    chromium.resolveProxy.mockResolvedValue('DIRECT');
    expect(await findAutoProxy({ type: 'system' }, target)).toBeUndefined();
    chromium.resolveProxy.mockResolvedValue('');
    await expect(findAutoProxy({ type: 'system' }, target)).rejects.toThrow(/no usable answer/);
  });

  it('skips a proxy that does not answer', async () => {
    const [dead, alive] = [await closedPort(), await listening()];
    chromium.resolveProxy.mockResolvedValue(
      `PROXY 127.0.0.1:${dead}; PROXY 127.0.0.1:${alive}; DIRECT`
    );
    expect(await findAutoProxy({ type: 'system' }, target)).toMatchObject({ port: alive });
    chromium.resolveProxy.mockResolvedValue(`PROXY 127.0.0.1:${dead}; DIRECT`);
    expect(await findAutoProxy({ type: 'system' }, target)).toBeUndefined();
    chromium.resolveProxy.mockResolvedValue(`PROXY 127.0.0.1:${dead}; SOCKS5 127.0.0.1:${dead}`);
    expect(await findAutoProxy({ type: 'system' }, target)).toMatchObject({ type: 'http' });
  });
});

describe('a PAC file', () => {
  const source = { type: 'pac', pacUrl: PAC_URL } as const;

  it('is downloaded without a proxy and handed over as text', async () => {
    await findAutoProxy(source, target);
    await findAutoProxy(source, target);
    expect(chromium.setProxy).toHaveBeenNthCalledWith(1, { mode: 'direct' });
    expect(chromium.fetch).toHaveBeenCalledTimes(1);
    const config = chromium.setProxy.mock.calls[1]![0];
    expect(config.mode).toBe('pac_script');
    expect(Buffer.from(config.pacScript!.split(',')[1]!, 'base64').toString()).toBe(PAC);
  });

  it.each([
    ['an error page', async () => new Response('no', { status: 404 }), /wpad\.corp: HTTP 404/],
    ['a login page', async () => new Response('<html>'), /did not return a PAC file/],
    [
      'an oversized file',
      async () => new Response(PAC + ' '.repeat(1024 * 1024)),
      /did not return a PAC file/,
    ],
    [
      'an unreachable server',
      async () => Promise.reject(new Error('net::ERR_NAME_NOT_RESOLVED')),
      /Could not load the proxy PAC file from wpad\.corp: net::ERR_NAME_NOT_RESOLVED/,
    ],
  ])('stops the request on %s, then tries again', async (_name, answer, message) => {
    chromium.fetch.mockImplementationOnce(answer);
    await expect(findAutoProxy(source, target)).rejects.toThrow(message);
    expect(await findAutoProxy(source, target)).toMatchObject({ host: 'proxy.corp' });
  });

  it('stops waiting when the request is cancelled', async () => {
    const cancelled = new Error('cancelled');
    const failed = findAutoProxy({ type: 'pac' }, target, AbortSignal.abort(cancelled));
    await expect(failed).rejects.toBe(cancelled);

    let fail = (_error: Error): void => {};
    chromium.fetch.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        })
    );
    const controller = new AbortController();
    const waiting = findAutoProxy(source, target, controller.signal);
    controller.abort(cancelled);
    await expect(waiting).rejects.toBe(cancelled);
    await vi.waitFor(() => expect(chromium.fetch).toHaveBeenCalled());
    fail(new Error('too late to matter'));
  });

  it('needs an http(s) address', async () => {
    await expect(findAutoProxy({ type: 'pac' }, target)).rejects.toThrow(
      /no usable PAC file address/
    );
    await expect(
      findAutoProxy({ type: 'pac', pacUrl: 'file:///etc/passwd' }, target)
    ).rejects.toThrow(/PAC address rejected/);
    expect(chromium.fetch).not.toHaveBeenCalled();
  });

  it('is refreshed, keeping the known rules while its server is down', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await findAutoProxy(source, target);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    chromium.fetch.mockRejectedValueOnce(new Error('down'));
    expect(await findAutoProxy(source, target)).toMatchObject({ host: 'proxy.corp' });
    expect(chromium.fetch).toHaveBeenCalledTimes(2);
  });
});
