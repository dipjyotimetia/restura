import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';
import type { LoadedRequest } from '../collectionLoader';
import { executeWebSocket, executeWebSocketItem } from '../executors/websocket';

/**
 * Frame handling matches the app: a binary frame is base64 and a text frame
 * UTF-8 whatever their bytes look like, frames over 1 MiB are refused (1009),
 * and the hex opening message uses the app's parser.
 */

let server: Server;
let url: string;
const received: Array<{ data: Buffer; isBinary: boolean }> = [];
let closeCodes: number[] = [];

beforeAll(async () => {
  server = createServer();
  const wss = new WebSocketServer({ server });
  wss.on('connection', (socket: WebSocket, req) => {
    socket.on('message', (data, isBinary) => {
      received.push({ data: data as Buffer, isBinary });
    });
    socket.on('close', (code) => closeCodes.push(code));
    if (req.url === '/binary-text-bytes') socket.send(Buffer.from('hello'), { binary: true });
    if (req.url === '/text-control-bytes') socket.send('a\u0001b', { binary: false });
    if (req.url === '/huge') socket.send(Buffer.alloc(1024 * 1024 + 1, 0x61), { binary: true });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

const opts = { vars: {}, timeoutMs: 2000, allowLocalhost: true, wsDurationMs: 300 };

function messages(outcome: Awaited<ReturnType<typeof executeWebSocket>>): string[] {
  return (outcome.streamEvents ?? []).filter((e) => e.event === 'message').map((e) => e.data);
}

describe('CLI WebSocket frames', () => {
  it('base64-encodes a binary frame even when its bytes are printable', async () => {
    const outcome = await executeWebSocket({ url: `${url}/binary-text-bytes` }, opts);
    expect(messages(outcome)).toEqual([Buffer.from('hello').toString('base64')]);
  });

  it('keeps a text frame as UTF-8 even with control bytes', async () => {
    const outcome = await executeWebSocket({ url: `${url}/text-control-bytes` }, opts);
    expect(messages(outcome)).toEqual(['a\u0001b']);
  });

  it('refuses a frame over 1 MiB, closing with 1009', async () => {
    closeCodes = [];
    const outcome = await executeWebSocket({ url: `${url}/huge` }, { ...opts, wsDurationMs: 2000 });
    expect(outcome.passed).toBe(false);
    expect(messages(outcome)).toEqual([]);
    expect(outcome.errorMessage).toMatch(/max payload/i);
    await new Promise((r) => setTimeout(r, 50));
    expect(closeCodes).toContain(1009);
  });
});

function hexItem(body: string): LoadedRequest {
  return {
    relativePath: 'w',
    folderPath: [],
    type: 'websocket',
    request: {
      id: 'w',
      name: 'w',
      type: 'websocket',
      url: `${url}/echo`,
      headers: [],
      message: { body, format: 'hex' },
    },
  } as unknown as LoadedRequest;
}

describe('CLI WebSocket hex opening message', () => {
  it('accepts 0x-prefixed tokens, like the app', async () => {
    received.length = 0;
    const outcome = await executeWebSocketItem(hexItem('0x48 0x69'), opts);
    expect(outcome.passed).toBe(true);
    expect(received).toEqual([{ data: Buffer.from('Hi'), isBinary: true }]);
  });

  it('refuses a byte split across tokens, like the app', async () => {
    const outcome = await executeWebSocketItem(hexItem('4 8'), opts);
    expect(outcome.passed).toBe(false);
    expect(outcome.errorMessage).toMatch(/not valid hex/);
  });
});

describe('CLI WebSocket opening message size', () => {
  it('refuses an opening message over 1 MiB, like every app backend', async () => {
    received.length = 0;
    const item = hexItem('');
    (item.request as unknown as { message: { body: string; format: string } }).message = {
      body: 'a'.repeat(1024 * 1024 + 1),
      format: 'text',
    };
    const outcome = await executeWebSocketItem(item, opts);
    expect(outcome.passed).toBe(false);
    expect(outcome.errorMessage).toMatch(/limit is 1048576/);
    expect(received).toEqual([]);
  });
});
