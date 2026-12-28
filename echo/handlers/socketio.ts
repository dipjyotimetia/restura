/**
 * Socket.IO echo: Engine.IO v4 framing and session handling, with the official
 * `socket.io-parser` for the Socket.IO packets on top.
 *
 * A session that starts on WebSocket lives in the Worker for as long as its
 * socket does. HTTP long-polling spreads a session over many requests, and a
 * polling client may then move to WebSocket, so those sessions each get their
 * own Durable Object. Sessions never share anything: one visitor of this public
 * server cannot see another's events, so there is no broadcast namespace.
 *
 * Protocols: https://socket.io/docs/v4/engine-io-protocol/ and
 * https://socket.io/docs/v4/socket-io-protocol/
 */
import type { Context } from 'hono';
import { Decoder, Encoder, type Packet, PacketType } from 'socket.io-parser';
import type { EchoEnv } from '../index';
import { createMessageBudget, readTextCapped } from '../limits';
import { acceptWebSocket, type SocketLike } from '../webSocket';

const PING_INTERVAL_MS = 25_000;
const PING_TIMEOUT_MS = 20_000;
/** How long a WebSocket may take to take over from polling. */
const UPGRADE_TIMEOUT_MS = 10_000;
/** A client that sends no events for this long is disconnected. */
const IDLE_LIMIT_MS = 10 * 60_000;
/** Longest life of a session, however busy: a polling one uses metered Durable Object time. */
const MAX_AGE_MS = 15 * 60_000;
const MAX_PAYLOAD = 100_000;
const MAX_QUEUED = 1_000;
const MAX_QUEUED_BYTES = 1_000_000;
/** One attachment can appear many times in an event, so a small request can ask for a huge reply. */
const MAX_REPLY_BYTES = 2 * MAX_PAYLOAD;
/** Separates packets in a polling body. */
const SEPARATOR = '\x1e';

/** The handshake token `/admin` asks for. Not a secret: it is in the docs. */
const ADMIN_TOKEN = 'admin-token';

/** An Engine.IO packet: text with its type digit in front, or a binary message. */
type EnginePacket = string | Uint8Array;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

function toBytes(value: unknown): Uint8Array {
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(value as ArrayBuffer);
}

export class SocketIoSession {
  readonly sid: string;
  closed = false;
  /** The session is over, but a polling client has not been told yet. */
  private ending = false;
  private readonly encoder = new Encoder();
  private readonly decoder = new Decoder();
  private readonly namespaces = new Set<string>();
  private socket: SocketLike | null = null;
  /** Every open socket, also one that has not finished its upgrade. */
  private readonly sockets = new Set<SocketLike>();
  private queue: EnginePacket[] = [];
  private queuedBytes = 0;
  private pendingPoll: ((body: string) => void) | null = null;
  /** The client is moving to WebSocket: its polls must return at once. */
  private upgrading = false;
  private pingTimer: ReturnType<typeof setTimeout> | null = null;
  private awaitingPong = false;
  private readonly startedAt = Date.now();
  private lastEventAt = Date.now();
  private readonly withinBudget = createMessageBudget();
  private nextAckId = 0;
  /** Whether the handshake has gone out: so a socket attached now is an upgrade. */
  private sent = false;

  constructor(sid: string, upgrades: string[]) {
    this.sid = sid;
    this.decoder.on('decoded', (packet: Packet) => this.onPacket(packet));
    this.sendEngine(
      `0${JSON.stringify({
        sid,
        upgrades,
        pingInterval: PING_INTERVAL_MS,
        pingTimeout: PING_TIMEOUT_MS,
        maxPayload: MAX_PAYLOAD,
      })}`
    );
    this.schedulePing();
  }

  /** Answer a polling GET: what is queued, or the next packet when there is one. */
  poll(): Promise<string> {
    // One poll at a time; an older one still open belongs to a request the client gave up.
    this.pendingPoll?.('6');
    this.pendingPoll = null;
    if (this.queue.length === 0 && this.upgrading) return Promise.resolve('6');
    return new Promise((resolve) => {
      this.pendingPoll = resolve;
      this.flush();
      if (this.ending) this.close();
    });
  }

  /** Take a polling POST body. */
  receivePayload(body: string): void {
    for (const packet of body.split(SEPARATOR)) {
      this.receive(packet);
    }
  }

  /** Use a WebSocket: from the start, or as the upgrade of a polling session. */
  attach(socket: SocketLike): void {
    const isUpgrade = this.sent;
    // One socket per session, as in the reference server.
    if (this.closed || this.sockets.size > 0) {
      socket.close();
      return;
    }
    this.sockets.add(socket);
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', ({ data }) => {
      const size = typeof data === 'string' ? data.length : toBytes(data).byteLength;
      if (size > MAX_PAYLOAD) {
        if (this.socket === socket) this.close();
        else socket.close();
        return;
      }
      if (this.socket !== socket) {
        if (data === '2probe') {
          this.upgrading = true;
          socket.send('3probe');
          if (this.pendingPoll) this.sendEngine('6');
        } else if (data === '5' && !this.closed) {
          this.switchTo(socket);
        }
        return;
      }
      this.receive(typeof data === 'string' ? data : toBytes(data));
    });
    const onGone = () => {
      this.sockets.delete(socket);
      if (this.socket === socket) this.close();
      else this.upgrading = false;
    };
    socket.addEventListener('close', onGone);
    socket.addEventListener('error', onGone);
    if (!isUpgrade) {
      this.switchTo(socket);
      return;
    }
    setTimeout(() => {
      if (this.socket === socket || !this.sockets.has(socket)) return;
      onGone();
      socket.close();
    }, UPGRADE_TIMEOUT_MS);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.pingTimer as number | null);
    this.decoder.destroy();
    // `1` tells a polling client that the session is over.
    this.pendingPoll?.('1');
    this.pendingPoll = null;
    this.queue = [];
    for (const socket of this.sockets) {
      try {
        socket.close(1000);
      } catch {
        // The client closed it first.
      }
    }
    this.sockets.clear();
  }

  /**
   * Close, and tell the client that the server meant it. A client that only loses
   * its connection opens a new one, so an abandoned tab would never stop.
   */
  private end(): void {
    if (this.closed || this.ending) return;
    this.ending = true;
    for (const nsp of this.namespaces) {
      const packets = this.encoder.encode({ type: PacketType.DISCONNECT, nsp } as Packet);
      this.queue.push(...packets.map((packet) => `4${packet}`));
    }
    if (this.socket || this.pendingPoll) {
      this.flush();
      this.close();
      return;
    }
    // Between two polls: the next one takes the queue, if it comes.
    clearTimeout(this.pingTimer as number | null);
    this.pingTimer = setTimeout(() => this.close(), PING_TIMEOUT_MS);
  }

  private switchTo(socket: SocketLike): void {
    this.socket = socket;
    this.upgrading = false;
    this.pendingPoll?.('6');
    this.pendingPoll = null;
    this.flush();
  }

  private receive(packet: EnginePacket): void {
    if (this.closed || this.ending) return;
    if (!this.withinBudget()) {
      this.end();
      return;
    }
    try {
      if (typeof packet !== 'string') this.decoder.add(packet);
      else if (packet[0] === 'b') this.decoder.add(fromBase64(packet.slice(1)));
      else if (packet[0] === '4') this.decoder.add(packet.slice(1));
      else if (packet[0] === '1') this.close();
      else if (packet === '3' && this.awaitingPong) this.schedulePing();
    } catch {
      // Not a Socket.IO packet: the reference server drops the connection too.
      this.close();
    }
  }

  private sendEngine(packet: EnginePacket): void {
    if (this.closed || this.ending) return;
    if (this.queue.length >= MAX_QUEUED) {
      this.close();
      return;
    }
    this.queue.push(packet);
    this.queuedBytes += packet.length;
    this.flush();
  }

  private flush(): void {
    if (this.queue.length === 0) return;
    if (this.socket) {
      const packets = this.takeQueue();
      this.sent = true;
      for (const packet of packets) this.socket.send(packet);
    } else if (this.pendingPoll) {
      const resolve = this.pendingPoll;
      this.pendingPoll = null;
      const body = this.takeQueue()
        .map((packet) => (typeof packet === 'string' ? packet : `b${toBase64(packet)}`))
        .join(SEPARATOR);
      this.sent = true;
      resolve(body);
    }
  }

  private takeQueue(): EnginePacket[] {
    const packets = this.queue;
    this.queue = [];
    this.queuedBytes = 0;
    return packets;
  }

  /**
   * Ping, and close when no pong comes back. Only a pong starts the next round:
   * clients expect a ping every 25 seconds however much they send themselves.
   */
  private schedulePing(): void {
    clearTimeout(this.pingTimer as number | null);
    this.awaitingPong = false;
    this.pingTimer = setTimeout(() => {
      const now = Date.now();
      if (now - this.lastEventAt > IDLE_LIMIT_MS || now - this.startedAt > MAX_AGE_MS) {
        this.end();
        return;
      }
      this.awaitingPong = true;
      this.sendEngine('2');
      this.pingTimer = setTimeout(() => this.close(), PING_TIMEOUT_MS);
    }, PING_INTERVAL_MS);
  }

  private send(packet: Packet): void {
    const parts: EnginePacket[] = this.encoder
      .encode(packet)
      .map((part) => (typeof part === 'string' ? `4${part}` : toBytes(part)));
    const bytes = parts.reduce((sum, part) => sum + part.length, 0);
    if (bytes > MAX_REPLY_BYTES || this.queuedBytes + bytes > MAX_QUEUED_BYTES) {
      this.close();
      return;
    }
    for (const part of parts) this.sendEngine(part);
  }

  private onPacket(packet: Packet): void {
    const { nsp } = packet;
    if (packet.type === PacketType.CONNECT) {
      this.onConnect(nsp, packet.data);
      return;
    }
    if (!this.namespaces.has(nsp)) return;
    switch (packet.type) {
      case PacketType.DISCONNECT:
        this.namespaces.delete(nsp);
        return;
      case PacketType.EVENT:
      case PacketType.BINARY_EVENT:
        this.lastEventAt = Date.now();
        this.onEvent(nsp, packet.data, packet.id);
        return;
      case PacketType.ACK:
      case PacketType.BINARY_ACK:
        this.lastEventAt = Date.now();
        this.emit(nsp, ['question:answered', ...packet.data]);
        return;
    }
  }

  private onConnect(nsp: string, auth: unknown): void {
    const refusal =
      nsp === '/admin'
        ? (auth as { token?: unknown } | undefined)?.token !== ADMIN_TOKEN &&
          'forbidden: invalid admin token'
        : nsp !== '/' && 'Invalid namespace';
    if (refusal) {
      this.send({ type: PacketType.CONNECT_ERROR, nsp, data: { message: refusal } });
      return;
    }
    this.namespaces.add(nsp);
    this.send({ type: PacketType.CONNECT, nsp, data: { sid: crypto.randomUUID() } });
  }

  private onEvent(nsp: string, data: unknown[], ackId: number | undefined): void {
    const [event, ...args] = data;
    if (event === 'request-ack') {
      this.emit(nsp, ['question', args[0] ?? 'please ack'], this.nextAckId++);
    } else if (ackId !== undefined) {
      this.send({
        type: PacketType.ACK,
        nsp,
        id: ackId,
        data: args.map((original) => ({ ack: true, original })),
      });
    } else {
      this.emit(nsp, [`${String(event)}:${nsp === '/admin' ? 'admin-ack' : 'echo'}`, ...args]);
    }
  }

  private emit(nsp: string, data: unknown[], id?: number): void {
    this.send({ type: PacketType.EVENT, nsp, data, ...(id === undefined ? {} : { id }) });
  }
}

/** Engine.IO's own error replies, which clients know how to read. */
const refuse = (code: number, message: string): Response =>
  Response.json({ code, message }, { status: 400 });
const unknownSession = () => refuse(1, 'Session ID unknown');

const acceptSocket = (session: SocketIoSession): Response =>
  acceptWebSocket((socket) => session.attach(socket));

/** One long-polling session, kept in memory only. */
export class SocketIoSessionObject {
  session: SocketIoSession | null = null;

  private readonly sid: string;

  constructor(state: { id: { toString(): string } }) {
    this.sid = state.id.toString();
  }

  async fetch(request: Request): Promise<Response> {
    if (!new URL(request.url).searchParams.has('sid')) {
      this.session = new SocketIoSession(this.sid, ['websocket']);
      return this.poll(this.session);
    }
    const { session } = this;
    if (!session || session.closed) return unknownSession();
    if (request.headers.get('upgrade') === 'websocket') return acceptSocket(session);
    if (request.method === 'GET') return this.poll(session);

    const body = await readTextCapped(request, MAX_PAYLOAD);
    if (body === null) {
      session.close();
      return new Response(null, { status: 413 });
    }
    session.receivePayload(body);
    return new Response('ok', { headers: { 'content-type': 'text/html' } });
  }

  private async poll(session: SocketIoSession): Promise<Response> {
    return new Response(await session.poll(), {
      headers: { 'content-type': 'text/plain; charset=UTF-8', 'cache-control': 'no-store' },
    });
  }
}

export async function socketIoEcho(c: Context<{ Bindings: EchoEnv }>): Promise<Response> {
  const { method } = c.req;
  const sid = c.req.query('sid');
  const transport = c.req.query('transport');
  const isUpgrade = c.req.header('upgrade') === 'websocket';

  if (c.req.query('EIO') !== '4') return refuse(5, 'Unsupported protocol version');
  if (transport !== 'polling' && transport !== 'websocket') return refuse(0, 'Transport unknown');
  if ((transport === 'websocket') !== isUpgrade) return refuse(3, 'Bad request');
  if (method !== 'GET' && (method !== 'POST' || !sid)) return refuse(2, 'Bad handshake method');

  if (!sid && isUpgrade) return acceptSocket(new SocketIoSession(crypto.randomUUID(), []));

  const sessions = c.env.SOCKET_IO_SESSIONS;
  let id: DurableObjectId;
  try {
    id = sid ? sessions.idFromString(sid) : sessions.newUniqueId();
  } catch {
    return unknownSession();
  }
  try {
    return await sessions.get(id).fetch(c.req.raw);
  } catch (error) {
    // Most likely the daily Durable Object allowance of the free plan.
    console.error('Socket.IO session failed', error);
    const message = 'Long-polling is unavailable right now. Use the WebSocket transport.';
    return Response.json({ code: 3, message }, { status: 503 });
  }
}
