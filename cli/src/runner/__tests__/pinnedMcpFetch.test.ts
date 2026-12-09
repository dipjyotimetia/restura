import { createServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup }));

import {
  createPinnedMcpFetchSession,
  isNoProxyDestination,
  resolvePinnedMcpAddress,
} from '../pinnedMcpFetch.js';

describe('pinned MCP fetch', () => {
  afterEach(() => {
    lookup.mockReset();
  });

  it('rejects a DNS rebinding result before opening a connection', async () => {
    lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);

    await expect(resolvePinnedMcpAddress('https://rebind.example.test/mcp', false)).rejects.toThrow(
      /loopback|private/i
    );
  });

  it('allows private targets only with --allow-private-ips; loopback still needs localhost', async () => {
    lookup.mockResolvedValue([{ address: '10.1.2.3', family: 4 }]);
    await expect(resolvePinnedMcpAddress('https://mcp.corp.test/mcp', false)).rejects.toThrow(
      /private/i
    );
    await expect(
      resolvePinnedMcpAddress('https://mcp.corp.test/mcp', false, true)
    ).resolves.toEqual({ host: 'mcp.corp.test', ip: '10.1.2.3' });
    await expect(resolvePinnedMcpAddress('http://192.168.1.5/mcp', false)).rejects.toThrow(
      /private/i
    );
    await expect(resolvePinnedMcpAddress('http://192.168.1.5/mcp', false, true)).resolves.toEqual({
      host: '192.168.1.5',
      ip: '192.168.1.5',
    });

    lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    await expect(
      resolvePinnedMcpAddress('https://rebind.example.test/mcp', false, true)
    ).rejects.toThrow(/loopback/i);
    await expect(resolvePinnedMcpAddress('http://127.0.0.1/mcp', false, true)).rejects.toThrow(
      /localhost|loopback/i
    );
  });

  it('refuses redirects instead of following a potentially unsafe destination', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('test server did not expose a port');

    try {
      await expect(
        createPinnedMcpFetchSession(true).fetch(`http://127.0.0.1:${address.port}/mcp`)
      ).rejects.toThrow('redirects are not permitted');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  it('keeps the dispatcher alive until a streaming response body is consumed', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('data: first\n\n');
      setTimeout(() => response.end('data: final\n\n'), 40);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('test server did not expose a port');
    const session = createPinnedMcpFetchSession(true);

    try {
      const response = await Promise.race([
        session.fetch(`http://127.0.0.1:${address.port}/mcp`),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('headers timed out')), 1_000)
        ),
      ]);
      await expect(response.text()).resolves.toContain('data: final');
    } finally {
      await session.dispose();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  it('uses the same pinned session for shared HTTP executor fetches', async () => {
    const server = createServer((_request, response) => response.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('test server did not expose a port');
    const session = createPinnedMcpFetchSession(true);

    try {
      const response = await session.fetcher({
        url: `http://127.0.0.1:${address.port}/saved-request`,
        method: 'GET',
        headers: {},
      });
      await expect(response.text()).resolves.toBe('ok');
    } finally {
      await session.dispose();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  it('refuses a fetch whose DNS resolution finishes after session disposal', async () => {
    let resolveLookup!: (value: Array<{ address: string; family: number }>) => void;
    lookup.mockImplementation(
      () =>
        new Promise<Array<{ address: string; family: number }>>(
          (resolve) => (resolveLookup = resolve)
        )
    );
    const session = createPinnedMcpFetchSession(false);
    const pending = session.fetch('https://public.example.test/mcp');

    await session.dispose();
    resolveLookup([{ address: '93.184.216.34', family: 4 }]);
    await expect(pending).rejects.toThrow(/disposed/i);
  });

  it('rejects proxy configuration rather than silently bypassing it', () => {
    const previous = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = 'http://proxy.example.test:8080';
    try {
      expect(() => createPinnedMcpFetchSession(false)).toThrow(/cannot run with HTTPS_PROXY/i);
    } finally {
      if (previous === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = previous;
    }
  });
});

describe('isNoProxyDestination', () => {
  afterEach(() => {
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;
  });

  it('is false without NO_PROXY', () => {
    expect(isNoProxyDestination('https://mcp.example.com/x')).toBe(false);
  });

  it('matches exact hosts, domain suffixes, wildcards and ports', () => {
    process.env.NO_PROXY = 'internal.test, .corp.example, other.test:8443';
    expect(isNoProxyDestination('https://internal.test/mcp')).toBe(true);
    expect(isNoProxyDestination('https://a.corp.example/mcp')).toBe(true);
    expect(isNoProxyDestination('https://notcorp.example/mcp')).toBe(false);
    expect(isNoProxyDestination('https://other.test:8443/mcp')).toBe(true);
    expect(isNoProxyDestination('https://other.test/mcp')).toBe(false);
    process.env.NO_PROXY = '*';
    expect(isNoProxyDestination('https://anything.test')).toBe(true);
  });
});
