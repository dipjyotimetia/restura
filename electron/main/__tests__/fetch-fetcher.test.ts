// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fetch as undiciFetch } from 'undici';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../security/service-fetch', () => ({ createServiceFetch: vi.fn() }));

import { makeFetchFetcher } from '../handlers/fetch-fetcher';

let server: Server;
let url: string;

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(302, { location: '/next', etag: '"abc"', 'content-type': 'text/event-stream' });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('makeFetchFetcher', () => {
  // The pinned fetches come from npm undici, whose Headers is not Node's global
  // class. Injecting a global Headers here is what hid the bug before.
  it('hands the shared core headers it can read from an npm-undici response', async () => {
    const fetcher = makeFetchFetcher({
      redirect: 'manual',
      fetchImpl: undiciFetch as unknown as typeof fetch,
    });
    const res = await fetcher({
      url,
      method: 'GET',
      headers: {},
      body: undefined,
      signal: new AbortController().signal,
    });
    expect(res.headers).toBeInstanceOf(Headers);
    const headers = res.headers as Headers;
    expect(headers.get('location')).toBe('/next');
    expect(headers.get('etag')).toBe('"abc"');
    expect(Object.fromEntries(headers)['content-type']).toBe('text/event-stream');
  });
});
