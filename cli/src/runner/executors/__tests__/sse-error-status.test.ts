import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SseRequest } from '@shared/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeSse } from '../sse';

/**
 * A non-2xx SSE answer fails the item with its real status, even when the
 * error body is still streaming when the duration timer fires, and the error
 * body read is bounded.
 */

let server: Server;
let baseUrl: string;
const open: ServerResponse[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/stalled-503') {
      // An event-stream error answer whose body never ends.
      res.writeHead(503, { 'content-type': 'text/event-stream' });
      res.write('data: overloaded\n\n');
      open.push(res);
      return;
    }
    if (req.url === '/huge-500') {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('x'.repeat(11 * 1024 * 1024));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('nope');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const res of open) res.destroy();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function run(path: string, sseDurationMs = 300) {
  const request = {
    id: 's',
    name: 's',
    type: 'sse',
    url: `${baseUrl}${path}`,
    headers: [],
    params: [],
    auth: { type: 'none' },
  } as unknown as SseRequest;
  return executeSse(
    { relativePath: 's', folderPath: [], type: 'sse', request },
    { vars: {}, timeoutMs: 2000, allowLocalhost: true, sseDurationMs }
  );
}

describe('executeSse — non-2xx answers', () => {
  it('fails a 503 whose body is still streaming when the window ends', async () => {
    const outcome = await run('/stalled-503');
    expect(outcome.status).toBe(503);
    expect(outcome.passed).toBe(false);
    expect(outcome.errorMessage).toBe('SSE upstream returned 503');
    expect(outcome.transportError).toBeUndefined();
  });

  it('keeps a finished error body', async () => {
    const outcome = await run('/missing', 2000);
    expect(outcome).toMatchObject({
      status: 404,
      passed: false,
      responseBody: 'nope',
      errorMessage: 'SSE upstream returned 404',
    });
  });

  it('bounds the error body it reads', async () => {
    const outcome = await run('/huge-500', 5000);
    expect(outcome.status).toBe(500);
    expect(outcome.passed).toBe(false);
    expect(outcome.bodyBytes).toBeLessThanOrEqual(10 * 1024 * 1024);
    expect(outcome.responseBody?.length).toBeLessThanOrEqual(10 * 1024 * 1024);
  });
});
