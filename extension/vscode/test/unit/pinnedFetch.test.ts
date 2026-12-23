import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeHttpProxy } from '../../../../shared/protocol/http-proxy';
import type { RequestSpec } from '../../../../shared/protocol/types';
import { createNodeFetcher } from '../../src/util/nodeFetcher';

const resolved = vi.hoisted(() => ({ calls: 0 }));
vi.mock('node:dns/promises', () => ({
  lookup: async () => {
    resolved.calls++;
    return [{ address: '127.0.0.1', family: 4 }];
  },
}));

const policy = { allowLocalhost: true, allowPrivateIPs: true };
let server: Server;
let origin: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const packed = { gzip: gzipSync, br: brotliCompressSync, deflate: deflateSync };
    const name = (req.url ?? '').slice(1) as keyof typeof packed;
    if (name in packed) {
      res.setHeader('content-encoding', name);
      res.end(packed[name](`${name} text`));
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: '/echo' }).end('moved');
    } else if (req.url === '/empty') {
      res.writeHead(204).end();
    } else if (req.url === '/broken') {
      res.setHeader('content-encoding', 'gzip');
      res.end('not gzip');
    } else if (req.url === '/switch') {
      req.socket.end(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'
      );
    } else if (req.url !== '/hang') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () =>
        res.end(JSON.stringify([req.headers.host, req.method, Buffer.concat(chunks).toString()]))
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  // No resolver knows this name, so it is only reached at the checked address.
  origin = `http://api.checked.invalid:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  resolved.calls = 0;
});

const send = (path: string, spec: Partial<RequestSpec> = {}, signal?: AbortSignal) =>
  executeHttpProxy(
    { method: 'GET', url: `${origin}${path}`, headers: {}, params: {}, ...spec },
    createNodeFetcher(policy),
    { ...policy, ...(signal ? { signal } : {}) }
  );
const bodyOf = async (path: string, spec?: Partial<RequestSpec>) => {
  const result = await send(path, spec);
  if (!result.ok) throw new Error(result.payload.error);
  return result.response.body;
};

describe('createNodeFetcher', () => {
  it('connects to the address it checked, and looks it up once', async () => {
    const post = { method: 'POST', bodyType: 'text', data: 'héllo' } as const;
    const { host } = new URL(origin);
    expect(JSON.parse(await bodyOf('/echo', post))).toEqual([host, 'POST', 'héllo']);
    expect(resolved.calls).toBe(1);
  });

  it('checks each redirect target', async () => {
    expect(await bodyOf('/redirect')).toContain('GET');
    expect(resolved.calls).toBe(2);
  });

  it('refuses a name that resolves to a private address', async () => {
    const strict = createNodeFetcher({ allowLocalhost: true, allowPrivateIPs: false });
    const request = {
      url: `${origin}/echo`,
      method: 'GET',
      headers: {},
      body: undefined,
      signal: new AbortController().signal,
    };
    await expect(strict(request)).rejects.toThrow('private address');
  });

  it.each(['gzip', 'br', 'deflate'])('decodes %s', async (name) => {
    expect(await bodyOf(`/${name}`)).toBe(`${name} text`);
  });

  it('handles an empty response and a broken one', async () => {
    expect(await send('/empty')).toMatchObject({ ok: true, response: { status: 204 } });
    expect(await send('/broken')).toMatchObject({
      ok: false,
      payload: { error: expect.stringContaining('incorrect header check') },
    });
    expect(await send('/switch')).toMatchObject({ ok: false, status: 502 });
  });

  it('stops when the caller cancels', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    expect(await send('/hang', {}, controller.signal)).toMatchObject({ ok: false, status: 499 });
  });
});
