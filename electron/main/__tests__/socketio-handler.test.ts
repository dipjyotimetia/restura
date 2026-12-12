// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockHandle = vi.hoisted(() => vi.fn());
const mockEmitTo = vi.hoisted(() => vi.fn());
const mockResolveSafe = vi.hoisted(() =>
  vi.fn(async () => ({
    host: 'echo.example.com',
    ip: '203.0.113.1',
    port: 443,
    family: 4 as const,
  }))
);

// Fake socket.io-client: records lifecycle listeners, the manager's reconnect
// listeners, and the onAny catch-all so tests can fire connect/disconnect/
// application events without a real network connection.
const sioMock = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  class FakeManager {
    reconnecting = true;
    reconnection(): boolean {
      return this.reconnecting;
    }
    private listeners = new Map<string, Listener[]>();
    on(evt: string, cb: Listener): this {
      const arr = this.listeners.get(evt) ?? [];
      arr.push(cb);
      this.listeners.set(evt, arr);
      return this;
    }
    fire(evt: string, ...args: unknown[]): void {
      for (const cb of this.listeners.get(evt) ?? []) cb(...args);
    }
  }
  class FakeSocket {
    static instances: FakeSocket[] = [];
    id: string;
    connected = true;
    active = true;
    io = new FakeManager();
    url: string;
    opts: unknown;
    emit = vi.fn();
    /** Emit modifiers applied via `.volatile` / `.compress()`. */
    flags: string[] = [];
    get volatile(): this {
      this.flags.push('volatile');
      return this;
    }
    compress = vi.fn((v: boolean) => {
      this.flags.push(`compress:${v}`);
      return this;
    });
    disconnect = vi.fn(() => {
      this.connected = false;
    });
    private listeners = new Map<string, Listener[]>();
    private anyListeners: Listener[] = [];
    constructor(url: string, opts: unknown) {
      this.url = url;
      this.opts = opts;
      FakeSocket.instances.push(this);
      this.id = `sock-${FakeSocket.instances.length}`;
    }
    on(evt: string, cb: Listener): this {
      const arr = this.listeners.get(evt) ?? [];
      arr.push(cb);
      this.listeners.set(evt, arr);
      return this;
    }
    onAny(cb: Listener): this {
      this.anyListeners.push(cb);
      return this;
    }
    fire(evt: string, ...args: unknown[]): void {
      for (const cb of this.listeners.get(evt) ?? []) cb(...args);
    }
    /** Deliver an application event the way socket.io feeds onAny: (eventName, ...args). */
    fireAny(eventName: string, ...args: unknown[]): void {
      for (const cb of this.anyListeners) cb(eventName, ...args);
    }
  }
  const io = vi.fn((url: string, opts: unknown) => new FakeSocket(url, opts));
  return { FakeSocket, io };
});

vi.mock('electron', () => ({ ipcMain: { handle: mockHandle, removeHandler: vi.fn() } }));
// The handler loads socket.io-client lazily via a memoized dynamic import;
// vitest intercepts dynamic imports too, so this mock covers it.
vi.mock('socket.io-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('socket.io-client')>()),
  io: sioMock.io,
}));
// StreamRegistry + the handler emit through ipc-utils; mock it so emissions are
// observable and the real `electron` import inside ipc-utils never loads.
vi.mock('../ipc/ipc-utils', () => ({ emitTo: mockEmitTo }));
vi.mock('../security/safe-connect', () => ({
  resolveSafeAddress: mockResolveSafe,
  createPinnedLookup: () => vi.fn(),
}));

import { socketioChannels } from '@shared/socketio-constants';
import { IPC } from '../../shared/channels';
import {
  registerSocketIoHandlerIPC,
  socketIoRateLimiter,
  stopSocketIoCleanup,
} from '../handlers/socketio-handler';
import { setExecutionPolicy } from '../security/execution-policy';

type IpcHandler = (e: unknown, p: unknown) => Promise<{ success: boolean; error?: string }>;

function handlerFor(channel: string): IpcHandler {
  const call = mockHandle.mock.calls.find((c) => c[0] === channel);
  return call?.[1] as IpcHandler;
}

const TRUSTED_URL = 'file:///app/dist/web/index.html';
let nextSenderId = 2000;

/**
 * Fake IpcMainInvokeEvent. Fresh sender id per event so the real (module-level)
 * socketIoRateLimiter and bindRendererCleanup's per-id dedupe can't leak across tests.
 */
function makeEvent(frameUrl = TRUSTED_URL) {
  const id = nextSenderId++;
  const destroyedListeners: Array<() => void> = [];
  return {
    senderId: id,
    event: {
      sender: {
        id,
        isDestroyed: () => false,
        once: (evt: string, cb: () => void) => {
          if (evt === 'destroyed') destroyedListeners.push(cb);
        },
      },
      senderFrame: { url: frameUrl, parent: null },
    },
    destroy: () => destroyedListeners.splice(0).forEach((cb) => cb()),
  };
}

const validConnect = (connectionId: string) => ({
  connectionId,
  url: 'https://echo.example.com',
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('socketio-handler', () => {
  beforeEach(() => {
    setExecutionPolicy({
      security: { allowLocalhost: true, allowPrivateIPs: false },
      proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
      timeout: 30_000,
      tls: { verifySsl: true, serverCipherOrder: false },
      certificates: { clientCertificates: [], caCertificates: [] },
    });
    mockHandle.mockClear();
    mockEmitTo.mockClear();
    mockResolveSafe.mockClear();
    sioMock.io.mockClear();
    sioMock.FakeSocket.instances.length = 0;
    registerSocketIoHandlerIPC();
  });
  afterEach(() => stopSocketIoCleanup());

  it('registers exactly the IPC.socketio channels', () => {
    const channels = mockHandle.mock.calls.map((c) => c[0]).sort();
    expect(channels).toEqual(Object.values(IPC.socketio).sort());
  });

  it('applies the policy TLS material (custom CA, min TLS, ciphers) to the pinned agent', async () => {
    setExecutionPolicy({
      security: { allowLocalhost: true, allowPrivateIPs: false },
      proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
      timeout: 30_000,
      tls: {
        verifySsl: true,
        serverCipherOrder: false,
        minTlsVersion: 'TLSv1.3',
        cipherSuites: 'TLS_AES_256_GCM_SHA384',
      },
      certificates: {
        caCert: { pem: 'CUSTOM-CA-PEM' },
        clientCertificates: [],
        caCertificates: [],
      },
    });
    const { event } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, validConnect('tls'));
    const agent = (sioMock.FakeSocket.instances[0]!.opts as { agent: { options: unknown } }).agent;
    expect(agent.options).toMatchObject({
      ca: 'CUSTOM-CA-PEM',
      minVersion: 'TLSv1.3',
      ciphers: 'TLS_AES_256_GCM_SHA384',
    });
  });

  it('drops the registry entry on terminal events so it stops counting against the cap', async () => {
    const { event } = makeEvent();
    const connect = async (id: string) => {
      await handlerFor(IPC.socketio.connect)(event, validConnect(id));
      return sioMock.FakeSocket.instances.at(-1)!;
    };
    const active = async (s: { disconnect: unknown }) =>
      (s.disconnect as ReturnType<typeof vi.fn>).mock.calls.length;

    const failed = await connect('rf');
    failed.io.fire('reconnect_failed');
    expect(await active(failed)).toBe(1);

    const refused = await connect('refused');
    refused.active = false;
    mockEmitTo.mockClear();
    refused.fire('connect_error', new Error('unauthorized'));
    expect(mockEmitTo).toHaveBeenCalledWith(expect.any(Number), socketioChannels.error('refused'), {
      message: 'unauthorized',
      willRetry: false,
    });
    expect(await active(refused)).toBe(1);

    const kicked = await connect('kicked');
    kicked.active = false;
    kicked.fire('disconnect', 'io server disconnect');
    expect(await active(kicked)).toBe(1);

    const transient = await connect('transient');
    transient.fire('disconnect', 'transport close');
    expect(await active(transient)).toBe(0);

    // Reconnection off: the socket stays `active`, but nothing will retry.
    const noRetryError = await connect('no-retry-error');
    noRetryError.io.reconnecting = false;
    noRetryError.fire('connect_error', new Error('xhr poll error'));
    expect(await active(noRetryError)).toBe(1);

    const noRetryDrop = await connect('no-retry-drop');
    noRetryDrop.io.reconnecting = false;
    mockEmitTo.mockClear();
    noRetryDrop.fire('disconnect', 'transport close');
    expect(mockEmitTo).toHaveBeenCalledWith(
      expect.any(Number),
      socketioChannels.close('no-retry-drop'),
      { reason: 'transport close', willReconnect: false }
    );
    expect(await active(noRetryDrop)).toBe(1);
  });

  it('rejects socketio:connect from an untrusted frame before doing any work', async () => {
    const { event } = makeEvent('https://attacker.example/');
    await expect(handlerFor(IPC.socketio.connect)(event, validConnect('c1'))).rejects.toThrow(
      /untrusted frame/
    );
    expect(sioMock.io).not.toHaveBeenCalled();
    expect(mockResolveSafe).not.toHaveBeenCalled();
  });

  it('rejects an invalid payload via the Zod schema (non-http/ws scheme)', async () => {
    const { event } = makeEvent();
    await expect(
      handlerFor(IPC.socketio.connect)(event, { connectionId: 'c1', url: 'ftp://example.com/' })
    ).rejects.toThrow(/Invalid IPC payload for socketio:connect/);
    expect(sioMock.io).not.toHaveBeenCalled();
  });

  it('rejects a connect once the sender has drained its rate-limit bucket', async () => {
    const { event, senderId } = makeEvent();
    try {
      let guard = 0;
      while (socketIoRateLimiter.check(senderId) && guard++ < 1000) {
        /* drain the sender's bucket */
      }
      const res = await handlerFor(IPC.socketio.connect)(event, validConnect('c-rl'));
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/Rate limit/);
      expect(sioMock.io).not.toHaveBeenCalled();
    } finally {
      socketIoRateLimiter.dispose(senderId);
    }
  });

  it('hands io() the canonical URL, never the raw string', async () => {
    const { event } = makeEvent();
    const raw = 'http://echo.example.com\\@127.0.0.1:3000/';
    const res = await handlerFor(IPC.socketio.connect)(event, { connectionId: 'c-url', url: raw });
    expect(res.success).toBe(true);
    expect(sioMock.io.mock.calls[0]?.[0]).toBe(new URL(raw).href);
  });

  it('forwards lifecycle + application events to the owning renderer', async () => {
    const { event, senderId } = makeEvent();
    const res = await handlerFor(IPC.socketio.connect)(event, validConnect('c1'));
    expect(res.success).toBe(true);
    expect(mockResolveSafe).toHaveBeenCalledWith('https://echo.example.com', {
      allowLocalhost: true,
      allowPrivateIPs: false,
      allowedSchemes: ['http:', 'https:', 'ws:', 'wss:'],
    });

    const socket = sioMock.FakeSocket.instances[0]!;
    socket.fire('connect');
    expect(mockEmitTo).toHaveBeenCalledWith(senderId, socketioChannels.open('c1'), {
      socketId: socket.id,
    });

    socket.fireAny('price-update', { symbol: 'X' }, 42);
    expect(mockEmitTo).toHaveBeenCalledWith(senderId, socketioChannels.event('c1'), {
      eventName: 'price-update',
      args: [{ symbol: 'X' }, 42],
    });

    // Reserved lifecycle events are NOT double-forwarded through the catch-all.
    mockEmitTo.mockClear();
    socket.fireAny('disconnect', 'transport close');
    expect(mockEmitTo).not.toHaveBeenCalled();

    socket.fire('connect_error', new Error('boom'));
    expect(mockEmitTo).toHaveBeenCalledWith(senderId, socketioChannels.error('c1'), {
      message: 'boom',
      willRetry: true,
    });

    socket.io.fire('reconnect_attempt', 2);
    expect(mockEmitTo).toHaveBeenCalledWith(senderId, socketioChannels.reconnectAttempt('c1'), {
      attempt: 2,
    });

    // Unexpected disconnect (not explicitly requested) is forwarded as close.
    // A recoverable drop on an active socket with reconnection on is retried.
    socket.fire('disconnect', 'ping timeout');
    expect(mockEmitTo).toHaveBeenLastCalledWith(senderId, socketioChannels.close('c1'), {
      reason: 'ping timeout',
      willReconnect: true,
    });

    // Reconnection off never retries, so the entry is released (registry-removal test).
    socket.io.reconnecting = false;
    socket.fire('connect_error', new Error('xhr poll error'));
    expect(mockEmitTo).toHaveBeenLastCalledWith(senderId, socketioChannels.error('c1'), {
      message: 'xhr poll error',
      willRetry: false,
    });
  });

  it('socketio:emit forwards to the socket and reports Not connected for unknown ids', async () => {
    const { event } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, validConnect('c1'));
    const socket = sioMock.FakeSocket.instances[0]!;

    const ok = await handlerFor(IPC.socketio.emit)(event, {
      connectionId: 'c1',
      eventName: 'ping',
      args: ['a', 1],
    });
    expect(ok).toEqual({ success: true });
    expect(socket.emit).toHaveBeenCalledWith('ping', 'a', 1);

    const missing = await handlerFor(IPC.socketio.emit)(event, {
      connectionId: 'nope',
      eventName: 'ping',
      args: [],
    });
    expect(missing).toEqual({ success: false, error: 'Not connected' });
  });

  it('explicit disconnect tears the socket down and suppresses the trailing close event', async () => {
    const { event } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, validConnect('c1'));
    const socket = sioMock.FakeSocket.instances[0]!;

    const res = await handlerFor(IPC.socketio.disconnect)(event, { connectionId: 'c1' });
    expect(res).toEqual({ success: true });
    expect(socket.disconnect).toHaveBeenCalled();

    mockEmitTo.mockClear();
    socket.fire('disconnect', 'io client disconnect');
    expect(mockEmitTo.mock.calls.some((c) => c[1] === socketioChannels.close('c1'))).toBe(false);

    // The entry is gone: a subsequent emit reports Not connected.
    const after = await handlerFor(IPC.socketio.emit)(event, {
      connectionId: 'c1',
      eventName: 'ping',
      args: [],
    });
    expect(after).toEqual({ success: false, error: 'Not connected' });
  });

  it('reconnecting with the same id disposes the previous socket', async () => {
    const { event } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, validConnect('c1'));
    await handlerFor(IPC.socketio.connect)(event, validConnect('c1'));
    const [first, second] = sioMock.FakeSocket.instances;
    expect(first!.disconnect).toHaveBeenCalled();
    expect(second!.disconnect).not.toHaveBeenCalled();
  });

  it('lets two renderers independently use the same id and cleans up only the destroyed owner', async () => {
    const first = makeEvent();
    const second = makeEvent();
    await expect(
      handlerFor(IPC.socketio.connect)(first.event, validConnect('shared'))
    ).resolves.toEqual({ success: true });
    const firstSocket = sioMock.FakeSocket.instances[0]!;
    await expect(
      handlerFor(IPC.socketio.emit)(second.event, {
        connectionId: 'shared',
        eventName: 'not-owned',
        args: [],
      })
    ).resolves.toEqual({ success: false, error: 'Not connected' });
    await expect(
      handlerFor(IPC.socketio.disconnect)(second.event, { connectionId: 'shared' })
    ).resolves.toEqual({ success: true });
    expect(firstSocket.emit).not.toHaveBeenCalled();
    expect(firstSocket.disconnect).not.toHaveBeenCalled();

    await expect(
      handlerFor(IPC.socketio.connect)(second.event, validConnect('shared'))
    ).resolves.toEqual({ success: true });
    const secondSocket = sioMock.FakeSocket.instances[1]!;

    await expect(
      handlerFor(IPC.socketio.emit)(first.event, {
        connectionId: 'shared',
        eventName: 'first',
        args: ['one'],
      })
    ).resolves.toEqual({ success: true });
    await expect(
      handlerFor(IPC.socketio.emit)(second.event, {
        connectionId: 'shared',
        eventName: 'second',
        args: ['two'],
      })
    ).resolves.toEqual({ success: true });
    expect(firstSocket.emit).toHaveBeenCalledWith('first', 'one');
    expect(secondSocket.emit).toHaveBeenCalledWith('second', 'two');

    first.destroy();
    expect(firstSocket.disconnect).toHaveBeenCalled();
    expect(secondSocket.disconnect).not.toHaveBeenCalled();
    await expect(
      handlerFor(IPC.socketio.emit)(second.event, {
        connectionId: 'shared',
        eventName: 'still-live',
        args: [],
      })
    ).resolves.toEqual({ success: true });
    expect(secondSocket.emit).toHaveBeenCalledWith('still-live');
  });

  it('reserves concurrent same-id connects independently per renderer before DNS', async () => {
    const first = makeEvent();
    const second = makeEvent();
    const firstDns = deferred<{
      host: string;
      ip: string;
      port: number;
      family: 4;
    }>();
    const pinned = {
      host: 'echo.example.com',
      ip: '203.0.113.1',
      port: 443,
      family: 4 as const,
    };
    mockResolveSafe.mockImplementationOnce(() => firstDns.promise);

    const firstConnect = handlerFor(IPC.socketio.connect)(first.event, validConnect('raced'));
    const secondConnect = handlerFor(IPC.socketio.connect)(second.event, validConnect('raced'));

    expect(mockResolveSafe).toHaveBeenCalledTimes(2);
    await expect(secondConnect).resolves.toEqual({ success: true });
    expect(sioMock.FakeSocket.instances).toHaveLength(1);

    firstDns.resolve(pinned);
    await expect(firstConnect).resolves.toEqual({ success: true });
    expect(sioMock.FakeSocket.instances).toHaveLength(2);
    const firstSocket = sioMock.FakeSocket.instances[1]!;
    expect(firstSocket.disconnect).not.toHaveBeenCalled();

    firstSocket.fireAny('current-event', 'value');
    expect(mockEmitTo).toHaveBeenCalledWith(first.senderId, socketioChannels.event('raced'), {
      eventName: 'current-event',
      args: ['value'],
    });
  });

  it('keeps the first pending owner reconnect and suppresses stale socket events', async () => {
    const owner = makeEvent();
    await handlerFor(IPC.socketio.connect)(owner.event, validConnect('shared'));
    const previous = sioMock.FakeSocket.instances[0]!;
    const reconnectDns = deferred<{
      host: string;
      ip: string;
      port: number;
      family: 4;
    }>();
    mockResolveSafe.mockClear();
    sioMock.io.mockClear();
    mockResolveSafe.mockImplementationOnce(() => reconnectDns.promise);

    const firstReconnect = handlerFor(IPC.socketio.connect)(owner.event, validConnect('shared'));
    const secondReconnect = handlerFor(IPC.socketio.connect)(owner.event, validConnect('shared'));

    expect(mockResolveSafe).toHaveBeenCalledTimes(1);
    await expect(secondReconnect).resolves.toEqual({ success: false, error: 'Not connected' });
    expect(sioMock.io).not.toHaveBeenCalled();
    expect(sioMock.FakeSocket.instances).toHaveLength(1);

    reconnectDns.resolve({
      host: 'echo.example.com',
      ip: '203.0.113.1',
      port: 443,
      family: 4,
    });
    await expect(firstReconnect).resolves.toEqual({ success: true });
    const current = sioMock.FakeSocket.instances[1]!;
    expect(previous.disconnect).toHaveBeenCalled();
    expect(current.disconnect).not.toHaveBeenCalled();

    mockEmitTo.mockClear();
    previous.fire('connect');
    previous.fire('connect_error', new Error('stale'));
    previous.fireAny('stale-event', 'value');
    previous.io.fire('reconnect_attempt', 1);
    expect(mockEmitTo).not.toHaveBeenCalled();

    current.fireAny('current-event', 'value');
    expect(mockEmitTo).toHaveBeenCalledWith(owner.senderId, socketioChannels.event('shared'), {
      eventName: 'current-event',
      args: ['value'],
    });
  });

  it('releases a failed pending claim so another renderer can connect', async () => {
    const first = makeEvent();
    const second = makeEvent();
    mockResolveSafe.mockRejectedValueOnce(new Error('dns failed'));

    await expect(
      handlerFor(IPC.socketio.connect)(first.event, validConnect('retryable'))
    ).resolves.toEqual({
      success: false,
      error: 'dns failed',
    });
    await expect(
      handlerFor(IPC.socketio.connect)(second.event, validConnect('retryable'))
    ).resolves.toEqual({ success: true });
    expect(sioMock.FakeSocket.instances).toHaveLength(1);
  });

  it('releases a destroyed renderer pending claim and rejects its late setup', async () => {
    const first = makeEvent();
    const second = makeEvent();
    const firstDns = deferred<{
      host: string;
      ip: string;
      port: number;
      family: 4;
    }>();
    mockResolveSafe.mockImplementationOnce(() => firstDns.promise);

    const firstConnect = handlerFor(IPC.socketio.connect)(first.event, validConnect('released'));
    first.destroy();
    await expect(
      handlerFor(IPC.socketio.connect)(second.event, validConnect('released'))
    ).resolves.toEqual({ success: true });
    const winner = sioMock.FakeSocket.instances[0]!;

    firstDns.resolve({
      host: 'echo.example.com',
      ip: '203.0.113.1',
      port: 443,
      family: 4,
    });
    await expect(firstConnect).resolves.toEqual({ success: false, error: 'Not connected' });
    expect(sioMock.FakeSocket.instances).toHaveLength(1);
    expect(winner.disconnect).not.toHaveBeenCalled();
  });

  it('disconnect during a pending connect cancels it — no zombie socket is opened', async () => {
    const { event } = makeEvent();
    const dns = deferred<{ host: string; ip: string; port: number; family: 4 }>();
    mockResolveSafe.mockImplementationOnce(() => dns.promise);

    const connect = handlerFor(IPC.socketio.connect)(event, validConnect('pending'));
    await expect(
      handlerFor(IPC.socketio.disconnect)(event, { connectionId: 'pending' })
    ).resolves.toEqual({ success: true });

    dns.resolve({ host: 'echo.example.com', ip: '203.0.113.1', port: 443, family: 4 });
    await expect(connect).resolves.toEqual({ success: false, error: 'Not connected' });
    expect(sioMock.FakeSocket.instances).toHaveLength(0);
    const emit = await handlerFor(IPC.socketio.emit)(event, {
      connectionId: 'pending',
      eventName: 'ping',
      args: [],
    });
    expect(emit).toEqual({ success: false, error: 'Not connected' });
  });

  it('tears down the connection when its renderer is destroyed', async () => {
    const { event, destroy } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, validConnect('c1'));
    const socket = sioMock.FakeSocket.instances[0]!;

    destroy();
    expect(socket.disconnect).toHaveBeenCalled();
    const res = await handlerFor(IPC.socketio.emit)(event, {
      connectionId: 'c1',
      eventName: 'x',
      args: [],
    });
    expect(res).toEqual({ success: false, error: 'Not connected' });
  });

  it('stopSocketIoCleanup disconnects every live connection (register/teardown symmetry)', async () => {
    const { event } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, validConnect('c1'));
    await handlerFor(IPC.socketio.connect)(event, validConnect('c2'));

    stopSocketIoCleanup();
    for (const socket of sioMock.FakeSocket.instances) {
      expect(socket.disconnect).toHaveBeenCalled();
    }
  });

  it('fails clearly when execution policy proxy cannot be honored by DNS-pinned lookup', async () => {
    setExecutionPolicy({
      security: { allowLocalhost: true, allowPrivateIPs: false },
      proxy: {
        enabled: true,
        type: 'socks5',
        host: 'proxy.example.test',
        port: 1080,
        bypassList: [],
      },
      timeout: 30_000,
      tls: { verifySsl: true, serverCipherOrder: false },
      certificates: { clientCertificates: [], caCertificates: [] },
    });

    const { event } = makeEvent();
    const res = await handlerFor(IPC.socketio.connect)(event, validConnect('policy'));
    expect(res).toEqual({
      success: false,
      error: 'Configured SOCKS5 proxy cannot be honored by this DNS-pinned connection',
    });
    expect(mockResolveSafe).not.toHaveBeenCalled();
    expect(sioMock.io).not.toHaveBeenCalled();
  });

  it('passes reconnection tuning and the websocket maxPayload cap to socket.io-client', async () => {
    const { event } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, {
      ...validConnect('c-opts'),
      reconnectionDelayMax: 9_000,
      randomizationFactor: 0.2,
      auth: { token: 't', user: { id: 1, roles: ['a'] }, admin: true },
    });
    const opts = sioMock.FakeSocket.instances[0]!.opts as Record<string, unknown>;
    expect(opts).toMatchObject({
      reconnectionDelayMax: 9_000,
      randomizationFactor: 0.2,
      auth: { token: 't', user: { id: 1, roles: ['a'] }, admin: true },
      transportOptions: { websocket: { maxPayload: 1024 * 1024 } },
    });
  });

  it('always asks io() for a fresh Manager so connections never share a pinned agent', async () => {
    // With multiplexing, a second namespace on the same host would reuse the
    // first connection's Manager (its headers, query, agent and DNS pin), and
    // disposing the first would break the second.
    const { event } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, {
      ...validConnect('c-a'),
      namespace: '/a',
      forceNew: false,
    });
    await handlerFor(IPC.socketio.connect)(event, {
      ...validConnect('c-b'),
      namespace: '/b',
      extraHeaders: { 'x-tenant': 'b' },
    });
    expect(sioMock.io).toHaveBeenCalledTimes(2);
    for (const call of sioMock.io.mock.calls) {
      expect(call[1]).toMatchObject({ forceNew: true });
    }
    const [a, b] = sioMock.FakeSocket.instances;
    expect((a!.opts as { agent: unknown }).agent).not.toBe((b!.opts as { agent: unknown }).agent);
  });

  it('strips a server ack callback from IPC and answers it via socketio:reply-ack', async () => {
    const { event, senderId } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, validConnect('c-ack'));
    const socket = sioMock.FakeSocket.instances[0]!;
    const ack = vi.fn();
    socket.fireAny('question', { q: 1 }, ack);

    const call = mockEmitTo.mock.calls.find((c) => c[1] === socketioChannels.event('c-ack'));
    const payload = call?.[2] as { eventName: string; args: unknown[]; serverAckId?: string };
    expect(payload.args).toEqual([{ q: 1 }]);
    expect(payload.serverAckId).toEqual(expect.any(String));
    // Structured clone throws on functions — nothing callable may reach IPC.
    expect(() => structuredClone(payload)).not.toThrow();
    expect(senderId).toBe(call?.[0]);

    const reply = handlerFor(IPC.socketio.replyAck);
    expect(
      await reply(event, { connectionId: 'c-ack', serverAckId: payload.serverAckId, args: ['ok'] })
    ).toEqual({ success: true });
    expect(ack).toHaveBeenCalledWith('ok');

    // Single-use: a second reply is refused.
    const again = await reply(event, {
      connectionId: 'c-ack',
      serverAckId: payload.serverAckId,
      args: ['x'],
    });
    expect(again.success).toBe(false);
    expect(ack).toHaveBeenCalledTimes(1);

    // Another renderer cannot answer this connection's acks.
    const other = makeEvent();
    expect(
      await reply(other.event, {
        connectionId: 'c-ack',
        serverAckId: payload.serverAckId,
        args: [],
      })
    ).toEqual({ success: false, error: 'Not connected' });
  });

  it('forwards application events named reconnect* (only Socket-level names are reserved)', async () => {
    const { event, senderId } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, validConnect('c-rc'));
    sioMock.FakeSocket.instances[0]!.fireAny('reconnect', 'app');
    expect(mockEmitTo).toHaveBeenCalledWith(senderId, socketioChannels.event('c-rc'), {
      eventName: 'reconnect',
      args: ['app'],
    });
  });

  it('replaces oversize payloads and encodes binary before IPC', async () => {
    const { event, senderId } = makeEvent();
    await handlerFor(IPC.socketio.connect)(event, validConnect('c-big'));
    const socket = sioMock.FakeSocket.instances[0]!;

    socket.fireAny('blob', new Uint8Array(2 * 1024 * 1024));
    const big = mockEmitTo.mock.calls.find((c) => c[1] === socketioChannels.event('c-big'));
    expect((big?.[2] as { args: unknown[] }).args).toEqual([
      expect.stringMatching(/payload omitted: 2\.0 MB exceeds the 1\.0 MB limit/),
    ]);

    mockEmitTo.mockClear();
    socket.fireAny('small', Buffer.from([1, 2, 3]));
    expect(mockEmitTo).toHaveBeenCalledWith(senderId, socketioChannels.event('c-big'), {
      eventName: 'small',
      args: [{ $binary: 'AQID' }],
    });
  });

  it('applies volatile / compress modifiers and a per-emit ack timeout', async () => {
    vi.useFakeTimers();
    try {
      const { event, senderId } = makeEvent();
      await handlerFor(IPC.socketio.connect)(event, validConnect('c-mod'));
      const socket = sioMock.FakeSocket.instances[0]!;
      const res = await handlerFor(IPC.socketio.emit)(event, {
        connectionId: 'c-mod',
        eventName: 'tick',
        args: [new Uint8Array([9])],
        volatile: true,
        compress: false,
        ackId: 'a1',
        ackTimeoutMs: 250,
      });
      expect(res).toEqual({ success: true });
      expect(socket.flags).toEqual(['volatile', 'compress:false']);
      expect(socket.emit).toHaveBeenCalledWith('tick', new Uint8Array([9]), expect.any(Function));

      vi.advanceTimersByTime(250);
      expect(mockEmitTo).toHaveBeenCalledWith(senderId, socketioChannels.ack('c-mod'), {
        ackId: 'a1',
        error: 'timeout',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects an oversized handshake auth payload', async () => {
    const { event } = makeEvent();
    await expect(
      handlerFor(IPC.socketio.connect)(event, {
        ...validConnect('c-auth'),
        auth: { blob: 'x'.repeat(70 * 1024) },
      })
    ).rejects.toThrow(/Invalid IPC payload/);
  });
});
