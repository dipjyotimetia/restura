import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { executeHttpProxy } from '@shared/protocol/http-proxy';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createUndiciFetcher } from '../undiciFetcher';

let server: Server;
let closed: Promise<void>;
let url: string;
beforeAll(async () => {
  let onClosed = () => {};
  closed = new Promise((resolve) => {
    onClosed = resolve;
  });
  server = createServer((req, res) => {
    if (req.url === '/endless') {
      // Announces more than it sends: only the caller can end this one.
      res.writeHead(200, { 'content-length': '5000000' });
      res.write('x'.repeat(1000));
      res.on('close', onClosed);
      return;
    }
    if (req.url === '/chunked') res.writeHead(200, { 'transfer-encoding': 'chunked' });
    res.end('x'.repeat(50_000));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const get = (path: string) =>
  executeHttpProxy(
    {
      method: 'GET',
      url: `${url}${path}`,
      headers: {},
      params: {},
      bodyType: 'none',
      timeout: 5000,
    },
    createUndiciFetcher(),
    { allowLocalhost: true, maxResponseBytes: 10 }
  );

it.each(['/announced', '/chunked'])(
  'refuses an answer over the limit without an uncaught error: %s',
  async (path) => {
    const uncaught: unknown[] = [];
    const listeners = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', (error) => uncaught.push(error));
    try {
      for (let i = 0; i < 20; i++) expect(await get(path)).toMatchObject({ status: 413 });
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      process.removeAllListeners('uncaughtException');
      for (const listener of listeners) process.on('uncaughtException', listener);
    }
    expect(uncaught).toEqual([]);
  }
);

it('closes the connection of an answer that it does not read', async () => {
  expect(await get('/endless')).toMatchObject({ status: 413 });
  await closed;
});
