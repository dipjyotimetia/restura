// @vitest-environment node

import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../env';
import { websocketHandler } from '../websocket';
import { wsTicket } from '../ws-ticket';

type Listener = (ev: unknown) => void;

class FakeSocket {
  readonly closes: Array<{ code: number | undefined; reason: string | undefined }> = [];
  readonly sent: Array<string | ArrayBuffer> = [];
  accepted = false;
  throwOnSend = false;
  throwOnClose = false;
  private readonly listeners = new Map<string, Listener[]>();
  accept(): void {
    this.accepted = true;
  }
  send(data: string | ArrayBuffer): void {
    if (this.throwOnSend) throw new Error('peer closed');
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    if (this.throwOnClose) throw new Error('already closed');
    this.closes.push({ code, reason });
  }
  addEventListener(type: string, cb: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), cb]);
  }
  fire(type: string, ev: unknown): void {
    for (const cb of this.listeners.get(type) ?? []) cb(ev);
  }
}

const DEV: Env = { ENVIRONMENT: 'development', DEV_BYPASS_AUTH: 'true' };
const PROD: Env = { ENVIRONMENT: 'production' } as Env;

function makeApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.post('/api/ws-ticket', wsTicket);
  app.get('/api/ws', websocketHandler);
  return app;
}

async function mint(app: ReturnType<typeof makeApp>, env: Env, body: Record<string, unknown>) {
  const res = await app.request(
    '/api/ws-ticket',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    env
  );
  return ((await res.json()) as { ticket?: string }).ticket;
}

function stubRuntime(fetchImpl: (url: string, init?: RequestInit) => Promise<unknown>) {
  const client = new FakeSocket();
  const server = new FakeSocket();
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0 = client;
      1 = server;
    }
  );
  const fetchMock = vi.fn(fetchImpl);
  vi.stubGlobal('fetch', fetchMock);
  return { client, server, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('websocketHandler request gating', () => {
  it('answers 426 when the Upgrade header is missing', async () => {
    const res = await makeApp().request('/api/ws?ticket=x', {}, DEV);
    expect(res.status).toBe(426);
    expect(await res.json()).toEqual({ error: 'Upgrade: websocket required' });
  });

  it('answers 400 when the ticket is missing', async () => {
    const res = await makeApp().request('/api/ws', { headers: { Upgrade: 'websocket' } }, DEV);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Missing ticket query param' });
  });

  it('answers 401 for an unknown ticket', async () => {
    const res = await makeApp().request(
      '/api/ws?ticket=nope',
      { headers: { Upgrade: 'websocket' } },
      DEV
    );
    expect(res.status).toBe(401);
  });

  it('consumes a ticket once, so replaying it is refused', async () => {
    stubRuntime(async () => ({ webSocket: null }));
    const app = makeApp();
    const ticket = await mint(app, DEV, { target: 'wss://echo.example/ws' });
    await app.request(`/api/ws?ticket=${ticket}`, { headers: { Upgrade: 'websocket' } }, DEV);
    const replay = await app.request(
      `/api/ws?ticket=${ticket}`,
      { headers: { Upgrade: 'websocket' } },
      DEV
    );
    expect(replay.status).toBe(401);
  });

  it('refuses a loopback target outside local dev with 400', async () => {
    const { fetchMock } = stubRuntime(async () => ({ webSocket: null }));
    const app = makeApp();
    const ticket = await mint(app, DEV, { target: 'ws://127.0.0.1:9/ws' });
    // Redeemed by a production-configured worker: the SSRF guard must apply.
    const res = await app.request(
      `/api/ws?ticket=${ticket}`,
      { headers: { Upgrade: 'websocket' } },
      PROD
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/^Invalid target: /);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('websocketHandler upstream failures', () => {
  // Node's Response rejects status 101, so the handler's own response becomes a
  // 500 after the sockets are wired; the sockets are what these tests assert.
  async function connect(
    fetchImpl: (url: string, init?: RequestInit) => Promise<unknown>,
    body: Record<string, unknown> = { target: 'wss://echo.example/ws' }
  ) {
    const rt = stubRuntime(fetchImpl);
    const app = makeApp();
    const ticket = await mint(app, DEV, body);
    await app.request(`/api/ws?ticket=${ticket}`, { headers: { Upgrade: 'websocket' } }, DEV);
    return rt;
  }

  it('closes the client with 1011 and the cause when the upstream connect throws', async () => {
    const { server } = await connect(async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(server.closes).toEqual([
      { code: 1011, reason: 'Upstream connect failed: ECONNREFUSED' },
    ]);
  });

  it('describes a non-Error connect failure and truncates a long reason', async () => {
    const { server } = await connect(async () => {
      throw 'x'.repeat(400);
    });
    expect(server.closes[0]?.code).toBe(1011);
    expect(new TextEncoder().encode(server.closes[0]?.reason ?? '').byteLength).toBeLessThanOrEqual(
      123
    );
  });

  it('closes the client with 1002 when the upstream does not upgrade', async () => {
    const { server } = await connect(async () => ({ webSocket: null }));
    expect(server.closes).toEqual([{ code: 1002, reason: 'Upstream did not upgrade' }]);
  });

  it('dials the http(s) form of the target without following redirects and sends no protocol header when none are requested', async () => {
    const { fetchMock } = await connect(async () => ({ webSocket: new FakeSocket() }), {
      target: 'wss://echo.example/ws',
      protocols: [],
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://echo.example/ws');
    expect(init.redirect).toBe('manual');
    expect((init.headers as Record<string, string>)['Sec-WebSocket-Protocol']).toBeUndefined();
  });
});

describe('websocketHandler frame pipe', () => {
  async function piped() {
    const upstream = new FakeSocket();
    const rt = stubRuntime(async () => ({ webSocket: upstream }));
    const app = makeApp();
    const ticket = await mint(app, DEV, { target: 'wss://echo.example/ws' });
    await app.request(`/api/ws?ticket=${ticket}`, { headers: { Upgrade: 'websocket' } }, DEV);
    return { server: rt.server, upstream };
  }

  it('accepts both ends of the relay', async () => {
    const { server, upstream } = await piped();
    expect(server.accepted).toBe(true);
    expect(upstream.accepted).toBe(true);
  });

  it('relays text and binary frames in both directions', async () => {
    const { server, upstream } = await piped();
    const buf = new ArrayBuffer(8);
    server.fire('message', { data: 'hello' });
    server.fire('message', { data: buf });
    upstream.fire('message', { data: 'pong' });
    expect(upstream.sent).toEqual(['hello', buf]);
    expect(server.sent).toEqual(['pong']);
  });

  it('closes both sides with 1009 on an oversized binary frame', async () => {
    const { server, upstream } = await piped();
    server.fire('message', { data: new ArrayBuffer(1024 * 1024 + 1) });
    expect(server.closes).toEqual([{ code: 1009, reason: 'Frame too large' }]);
    expect(upstream.closes).toEqual([{ code: 1009, reason: undefined }]);
    expect(upstream.sent).toEqual([]);
  });

  it('measures a large string by encoded bytes: multi-byte text over the cap is refused, ASCII at the cap passes', async () => {
    const { server, upstream } = await piped();
    // 400k chars x 3 bytes = 1.2 MB > 1 MiB although the char count is under it.
    server.fire('message', { data: '€'.repeat(400_000) });
    expect(server.closes[0]?.code).toBe(1009);
    // ASCII right at the cap: the 4x upper bound exceeds the budget, so it is
    // encoded and found to fit.
    const { server: s2, upstream: u2 } = await piped();
    const exact = 'a'.repeat(1024 * 1024);
    s2.fire('message', { data: exact });
    expect(u2.sent).toEqual([exact]);
    expect(upstream.sent).toEqual([]);
  });

  it('swallows a send to a peer that already closed', async () => {
    const { server, upstream } = await piped();
    upstream.throwOnSend = true;
    expect(() => server.fire('message', { data: 'late' })).not.toThrow();
  });

  it('swallows a close forwarded to a peer that already closed', async () => {
    const { server, upstream } = await piped();
    upstream.throwOnClose = true;
    expect(() => server.fire('close', { code: 1000, reason: 'bye' })).not.toThrow();
  });
});
