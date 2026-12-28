// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { SocketIoSession, SocketIoSessionObject } from '../handlers/socketio';
import app from '../index';
import { resetRateLimiter } from '../middleware/rateLimiter';
import type { SocketLike } from '../webSocket';

/** Durable Objects as the Worker sees them: one object per id, ids it issued only. */
function fakeNamespace() {
  const objects = new Map<string, SocketIoSessionObject>();
  return {
    objects,
    newUniqueId: () => crypto.randomUUID(),
    idFromString: (id: string) => {
      if (!objects.has(id)) throw new TypeError('Invalid Durable Object ID');
      return id;
    },
    get: (id: string) => {
      const object = objects.get(id) ?? new SocketIoSessionObject({ id });
      objects.set(id, object);
      return object;
    },
  };
}

let namespace: ReturnType<typeof fakeNamespace>;
let server: Server;
let url: string;
const clients: Socket[] = [];

const env = () => ({ SOCKET_IO_SESSIONS: namespace as unknown as DurableObjectNamespace });
const get = (query: string, init?: RequestInit) =>
  app.request(`http://localhost/socket.io/?${query}`, init, env());

/** The Worker behind a Node server, so that the real client can call it. */
beforeEach(async () => {
  resetRateLimiter();
  namespace = fakeNamespace();
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const reply = await app.request(
      `http://localhost${req.url}`,
      {
        method: req.method ?? 'GET',
        headers: { 'user-agent': 'test' },
        ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}),
      },
      env()
    );
    res.writeHead(reply.status, Object.fromEntries(reply.headers));
    res.end(await reply.text());
  });
  // Node has no WebSocketPair, so the bridge hands over the socket itself.
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (socket, req) => {
    const sid = new URL(req.url ?? '', 'http://localhost').searchParams.get('sid');
    const session = sid ? namespace.objects.get(sid)?.session : new SocketIoSession('ws', []);
    session?.attach(socket as unknown as SocketLike);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function connect(options: Parameters<typeof io>[1] = {}, nsp = '/'): Socket {
  const client = io(url + nsp, { reconnection: false, forceNew: true, ...options });
  clients.push(client);
  return client;
}
const next = (client: Socket, event: string) =>
  new Promise<unknown[]>((resolve) => client.once(event, (...args) => resolve(args)));

describe.each(['polling', 'websocket'])('Socket.IO echo over %s', (transport) => {
  const open = () => connect({ transports: [transport] });

  it('sends an event back with :echo in its name', async () => {
    const client = open();
    client.emit('greet', { name: 'Ada' }, 2);
    expect(await next(client, 'greet:echo')).toEqual([{ name: 'Ada' }, 2]);
  });

  it('returns binary arguments', async () => {
    const client = open();
    client.emit('file', Buffer.from([0, 1, 255]));
    const [bytes] = await next(client, 'file:echo');
    expect([...Buffer.from(bytes as ArrayBuffer)]).toEqual([0, 1, 255]);
  });

  it('answers an acknowledgement, and asks for one', async () => {
    const client = open();
    expect(await client.timeout(2_000).emitWithAck('greet', 1)).toEqual({ ack: true, original: 1 });
    client.on('question', (question, reply) => reply(`${question} yes`));
    client.emit('request-ack', 'sure?');
    expect(await next(client, 'question:answered')).toEqual(['sure? yes']);
  });
});

describe('Socket.IO echo sessions', () => {
  it('moves from polling to WebSocket without losing events', async () => {
    const client = connect();
    const replies: unknown[] = [];
    client.on('n:echo', (n) => replies.push(n));
    await next(client, 'connect');
    for (let n = 0; n < 20; n++) client.emit('n', n);
    await vi.waitFor(() => expect(client.io.engine.transport.name).toBe('websocket'));
    client.emit('n', 20);
    await vi.waitFor(() => expect(replies).toEqual(Array.from({ length: 21 }, (_, n) => n)));
  });

  it('lets /admin in with its token only, and refuses an unknown namespace', async () => {
    const [refused] = await next(connect({}, '/admin'), 'connect_error');
    expect((refused as Error).message).toBe('forbidden: invalid admin token');
    const [unknown] = await next(connect({}, '/nope'), 'connect_error');
    expect((unknown as Error).message).toBe('Invalid namespace');

    const admin = connect({ auth: { token: 'admin-token' } }, '/admin');
    admin.emit('ping', 1);
    expect(await next(admin, 'ping:admin-ack')).toEqual([1]);
  });

  it.each([
    ['EIO=3&transport=polling', 5, 'Unsupported protocol version'],
    ['EIO=4&transport=carrier-pigeon', 0, 'Transport unknown'],
    ['EIO=4&transport=polling&sid=unknown', 1, 'Session ID unknown'],
    ['EIO=4&transport=websocket', 3, 'Bad request'],
  ])('refuses %s', async (query, code, message) => {
    const res = await get(query);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code, message });
  });

  it('refuses a POST that starts a session, and one that is too large', async () => {
    expect((await get('EIO=4&transport=polling', { method: 'POST', body: '40' })).status).toBe(400);

    const { sid } = JSON.parse((await (await get('EIO=4&transport=polling')).text()).slice(1));
    const session = `EIO=4&transport=polling&sid=${sid}`;
    const body = `42["big","${'x'.repeat(100_000)}"]`;
    expect((await get(session, { method: 'POST', body })).status).toBe(413);
    expect((await get(session)).status).toBe(400);
  });

  it('ends a session on a packet it cannot read', async () => {
    const { sid } = JSON.parse((await (await get('EIO=4&transport=polling')).text()).slice(1));
    const session = `EIO=4&transport=polling&sid=${sid}`;
    await get(session, { method: 'POST', body: 'b!!!' });
    expect((await get(session)).status).toBe(400);
  });
});

describe('Socket.IO echo limits', () => {
  it('refuses a reply that repeats one attachment many times', async () => {
    const session = new SocketIoSession('s', []);
    session.receivePayload('40');
    const placeholders = Array(5).fill('{"_placeholder":true,"num":0}').join();
    session.receivePayload(`451-["e",${placeholders}]\x1eb${btoa('x'.repeat(50_000))}`);
    expect(session.closed).toBe(true);
  });

  it('closes a client that sends but never polls', () => {
    const session = new SocketIoSession('s', []);
    session.receivePayload('40');
    for (let n = 0; n < 11; n++) session.receivePayload(`42["e","${'x'.repeat(99_000)}"]`);
    expect(session.closed).toBe(true);
  });
});

describe('Socket.IO echo timers', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('pings, and closes when no pong comes', async () => {
    const session = new SocketIoSession('s', []);
    await session.poll();
    const ping = session.poll();
    vi.advanceTimersByTime(25_000);
    expect(await ping).toBe('2');
    vi.advanceTimersByTime(20_000);
    expect(session.closed).toBe(true);
  });

  it('pings a client that keeps sending', async () => {
    const session = new SocketIoSession('s', []);
    await session.poll();
    const ping = session.poll();
    for (let s = 0; s < 25; s += 5) {
      session.receivePayload('3');
      vi.advanceTimersByTime(5_000);
    }
    expect(await ping).toBe('2');
  });

  it('closes an upgrade that is never finished, and every socket with the session', async () => {
    const socket = () => ({ send: vi.fn(), close: vi.fn(), addEventListener: vi.fn() });
    const session = new SocketIoSession('s', ['websocket']);
    await session.poll();
    const stalled = socket();
    session.attach(stalled);
    const second = socket();
    session.attach(second);
    expect(second.close).toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(stalled.close).toHaveBeenCalled();

    const open = socket();
    session.attach(open);
    session.close();
    expect(open.close).toHaveBeenCalled();
    const late = socket();
    session.attach(late);
    expect(late.close).toHaveBeenCalled();
  });

  it('closes a client that sends no events for ten minutes', async () => {
    const session = new SocketIoSession('s', []);
    for (let minute = 0; minute < 11 && !session.closed; minute += 25 / 60) {
      void session.poll();
      vi.advanceTimersByTime(25_000);
      session.receivePayload('3');
    }
    expect(session.closed).toBe(true);
  });
});

describe('Socket.IO echo session length', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('ends a busy session after 15 minutes, with a disconnect the client will not retry', async () => {
    const session = new SocketIoSession('s', []);
    session.receivePayload('40');
    await session.poll();
    let last = '';
    let minutes = 0;
    while (!session.closed && minutes < 30) {
      const poll = session.poll();
      vi.advanceTimersByTime(25_000);
      minutes += 25 / 60;
      last = await poll;
      session.receivePayload('3\x1e42["e"]');
      if (!session.closed) await session.poll();
    }
    expect(last).toBe('41');
    expect(minutes).toBeGreaterThan(15);
    expect(minutes).toBeLessThan(16);
  });

  it('ends a client that sends too many messages in a minute', () => {
    const session = new SocketIoSession('s', []);
    const sent: unknown[] = [];
    session.attach({ send: (data) => sent.push(data), close: vi.fn(), addEventListener: vi.fn() });
    session.receivePayload('40');
    for (let n = 0; n < 1_000; n++) session.receivePayload('42["e"]');
    expect(session.closed).toBe(true);
    expect(sent.at(-1)).toBe('41');
  });
});

describe('Socket.IO echo over its message budget, on polling', () => {
  it('gets its replies and a disconnect, so the client stays away', async () => {
    const client = connect({ transports: ['polling'], reconnection: true });
    await next(client, 'connect');
    let replies = 0;
    client.on('n:echo', () => replies++);
    for (let n = 0; n < 1_100; n++) client.emit('n', n);
    expect((await next(client, 'disconnect'))[0]).toBe('io server disconnect');
    expect(client.active).toBe(false);
    expect(replies).toBeGreaterThan(900);
  });

  it('ends anyway when the client never polls again', () => {
    vi.useFakeTimers();
    const session = new SocketIoSession('s', []);
    session.receivePayload('40');
    for (let n = 0; n < 1_000; n++) session.receivePayload('41');
    expect(session.closed).toBe(false);
    vi.advanceTimersByTime(20_000);
    expect(session.closed).toBe(true);
    vi.useRealTimers();
  });
});

describe('Socket.IO echo without Durable Objects', () => {
  it('points to WebSocket when a polling session cannot start', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    namespace.get = () => ({ fetch: () => Promise.reject(new Error('over quota')) }) as never;
    const res = await get('EIO=4&transport=polling');
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ message: expect.stringContaining('WebSocket') });
  });
});
