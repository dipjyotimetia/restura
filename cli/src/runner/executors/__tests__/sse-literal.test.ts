import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SseRequest } from '@shared/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeSse } from '../sse';

/**
 * Arazzo receive steps run SSE in literal mode, as HTTP steps do: `{{…}}` in
 * step data is sent as written, never expanded as a variable or helper.
 */

let server: Server;
let baseUrl: string;
const paths: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    paths.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: hi\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function run(literal: boolean) {
  const request = {
    id: 's',
    name: 's',
    type: 'sse',
    url: `${baseUrl}/events/{{$timestamp}}`,
    headers: [],
    params: [],
    auth: { type: 'none' },
  } as unknown as SseRequest;
  return executeSse(
    { relativePath: 's', folderPath: [], type: 'sse', request },
    { vars: {}, timeoutMs: 2000, allowLocalhost: true, sseDurationMs: 300, literal }
  );
}

describe('executeSse — literal mode', () => {
  it('sends `{{…}}` as written', async () => {
    paths.length = 0;
    await run(true);
    expect(decodeURIComponent(paths[0] ?? '')).toBe('/events/{{$timestamp}}');
  });

  it('still expands helpers outside literal mode', async () => {
    paths.length = 0;
    await run(false);
    expect(paths[0]).toMatch(/^\/events\/\d+$/);
  });
});
