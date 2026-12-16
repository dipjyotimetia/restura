import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { capRelayClientFrames } from '../websocket-node';

/**
 * The self-host relay's accept side refuses a client frame over 1 MiB while
 * reading it (1009), instead of buffering up to `ws`'s 100 MiB default before
 * the relay's own size check runs.
 */

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

async function startRelayLike() {
  const app = new Hono();
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app });
  capRelayClientFrames(wss);
  const onMessage = vi.fn();
  app.get(
    '/ws',
    upgradeWebSocket(() => ({ onMessage }))
  );
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
  });
  injectWebSocket(server);
  close = () =>
    new Promise<void>((r) => {
      wss.close();
      server.close(() => r());
    });
  const port = (server.address() as AddressInfo).port;
  return { url: `ws://127.0.0.1:${port}/ws`, onMessage, wss };
}

function sendAndWaitForClose(url: string, frame: Buffer): Promise<number> {
  return new Promise((resolve, reject) => {
    const client = new WebSocket(url);
    client.on('open', () => client.send(frame));
    client.on('close', (code) => resolve(code));
    client.on('error', reject);
    setTimeout(() => {
      client.terminate();
      resolve(-1);
    }, 1500);
  });
}

describe('capRelayClientFrames', () => {
  it('sets the 1 MiB cap on the accept-side server', async () => {
    const { wss } = await startRelayLike();
    expect(wss.options.maxPayload).toBe(1024 * 1024);
  });

  it('closes a client sending a frame over 1 MiB with 1009 before the relay sees it', async () => {
    const { url, onMessage } = await startRelayLike();
    const code = await sendAndWaitForClose(url, Buffer.alloc(1024 * 1024 + 1, 0x61));
    expect(code).toBe(1009);
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('still relays a frame at the cap', async () => {
    const { url, onMessage } = await startRelayLike();
    await sendAndWaitForClose(url, Buffer.alloc(1024 * 1024, 0x61));
    expect(onMessage).toHaveBeenCalledOnce();
  });
});
