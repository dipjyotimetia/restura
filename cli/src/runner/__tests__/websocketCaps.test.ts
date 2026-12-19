/**
 * `--ws-messages` captures exactly N frames, an early stop does not wait out
 * the whole duration for a peer that never acks the close, and a saved
 * `perMessageDeflate: false` turns the compression offer off (as desktop).
 */
import { createHash } from 'node:crypto';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { executeWebSocket } from '../executors/websocket';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()?.();
});

const opts = (over: Record<string, unknown> = {}) => ({
  vars: {},
  timeoutMs: 5000,
  allowLocalhost: true,
  ...over,
});

async function wsServer(onConnect: (ws: import('ws').WebSocket, extensions: string) => void) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', perMessageDeflate: true });
  wss.on('connection', (ws, req) =>
    onConnect(ws, String(req.headers['sec-websocket-extensions'] ?? ''))
  );
  await new Promise<void>((r) => wss.once('listening', () => r()));
  closers.push(
    () =>
      new Promise<void>((r) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => r());
      })
  );
  return `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
}

describe('WebSocket capture caps', () => {
  it('records no more than wsMaxMessages frames', async () => {
    const url = await wsServer((ws) => {
      for (let i = 0; i < 20; i++) ws.send(`m${i}`);
    });
    const out = await executeWebSocket({ url }, opts({ wsMaxMessages: 2, wsDurationMs: 3000 }));
    const messages = (out.streamEvents ?? []).filter((e) => e.event === 'message');
    expect(messages.map((m) => m.data)).toEqual(['m0', 'm1']);
  });

  it('cuts off a peer that never acks the close after the message cap', async () => {
    // A raw upgrade that sends one frame and then ignores everything.
    const server: Server = createHttpServer();
    server.on('upgrade', (req, socket) => {
      const accept = createHash('sha1')
        .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
      );
      socket.write(Buffer.from([0x81, 0x02, 0x68, 0x69])); // text frame "hi"
      socket.on('data', () => {});
      closers.push(async () => void socket.destroy());
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    closers.push(() => new Promise<void>((r) => server.close(() => r())));
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const started = Date.now();
    const out = await executeWebSocket({ url }, opts({ wsMaxMessages: 1, wsDurationMs: 8000 }));
    expect(Date.now() - started).toBeLessThan(4000);
    expect((out.streamEvents ?? []).filter((e) => e.event === 'message')).toHaveLength(1);
  });

  it('does not offer permessage-deflate when the item turns it off', async () => {
    const seen: string[] = [];
    const url = await wsServer((ws, ext) => {
      seen.push(ext);
      ws.close();
    });
    await executeWebSocket({ url, perMessageDeflate: false }, opts({ wsDurationMs: 1000 }));
    await executeWebSocket({ url }, opts({ wsDurationMs: 1000 }));
    expect(seen[0]).toBe('');
    expect(seen[1]).toContain('permessage-deflate');
  });
});
