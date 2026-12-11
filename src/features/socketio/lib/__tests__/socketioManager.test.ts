import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: unknown[]) => void;

// Fake browser socket.io-client: records options + listeners so tests can feed
// onAny deliveries (including a trailing server-ack callback).
const sio = vi.hoisted(() => {
  class FakeSocket {
    static last: FakeSocket | undefined;
    connected = true;
    active = true;
    reconnection = true;
    id = 'sock-1';
    url: string;
    opts: Record<string, unknown>;
    anyListeners: Listener[] = [];
    emitted: Array<{ flags: string[]; args: unknown[] }> = [];
    private flags: string[] = [];
    listeners = new Map<string, Listener>();
    managerListeners = new Map<string, Listener>();
    io = {
      on: (evt: string, cb: Listener) => {
        this.managerListeners.set(evt, cb);
        return this.io;
      },
      reconnection: () => this.reconnection,
    };
    constructor(url: string, opts: Record<string, unknown>) {
      this.url = url;
      this.opts = opts;
      FakeSocket.last = this;
    }
    on(evt: string, cb: Listener) {
      this.listeners.set(evt, cb);
      return this;
    }
    onAny(cb: Listener) {
      this.anyListeners.push(cb);
      return this;
    }
    get volatile() {
      this.flags.push('volatile');
      return this;
    }
    compress(v: boolean) {
      this.flags.push(`compress:${v}`);
      return this;
    }
    emit(...args: unknown[]) {
      this.emitted.push({ flags: this.flags, args });
      this.flags = [];
      return this;
    }
    removeAllListeners() {
      return this;
    }
    disconnect() {
      this.connected = false;
      return this;
    }
    fireAny(eventName: string, ...args: unknown[]) {
      for (const cb of this.anyListeners) cb(eventName, ...args);
    }
  }
  return {
    FakeSocket,
    io: (url: string, opts: Record<string, unknown>) => new FakeSocket(url, opts),
  };
});

vi.mock('socket.io-client', () => ({ io: sio.io }));

import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import type { StreamingVariableScope } from '@/lib/shared/streaming/messageVariables';
import { connectWithVariables } from '../connectWithVariables';
import { socketioManager } from '../socketioManager';

const scope: StreamingVariableScope = {
  values: { base: 'https://sio.example.com', secret: 's3cr3t', uid: '42' },
  secretNames: new Set(['secret']),
  handleNames: new Set(),
};

describe('socketioManager (browser)', () => {
  let id: string;
  // Inbound events are coalesced; settle the buffer before reading the store.
  const conn = () => {
    socketioManager.flushBuffer(id);
    return useSocketIOStore.getState().connections[id]!;
  };
  const socket = () => sio.FakeSocket.last!;

  beforeEach(() => {
    id = useSocketIOStore.getState().createConnection('{{base}}?token={{secret}}');
  });

  afterEach(() => {
    socketioManager.disconnect(id);
    useSocketIOStore.getState().removeConnection(id);
    sio.FakeSocket.last = undefined;
  });

  it('connects to the resolved URL without writing it back to the store (SIO-2)', () => {
    expect(connectWithVariables(id, scope)).toEqual({ ok: true });
    // The URL's query rides the `query` option (see the Query-tab test below).
    expect(socket().url).toBe('https://sio.example.com/');
    expect(socket().opts.query).toEqual({ token: 's3cr3t' });
    expect(conn().url).toBe('{{base}}?token={{secret}}');
  });

  it('sends both the URL query and Query-tab params, on a namespace too', () => {
    // engine.io replaces the `query` option with a query string found in the URL.
    const s = useSocketIOStore.getState();
    s.updateConnectionField(id, 'namespace', '/admin');
    s.updateConnectionField(id, 'query', [{ id: 'q', key: 'room', value: 'lobby', enabled: true }]);
    connectWithVariables(id, scope);
    expect(socket().url).toBe('https://sio.example.com/admin');
    expect(socket().opts.query).toEqual({ token: 's3cr3t', room: 'lobby' });
  });

  it('resolves {{var}} in the namespace and path without writing them back (#890)', () => {
    const s = useSocketIOStore.getState();
    s.updateConnectionField(id, 'namespace', '/tenant-{{uid}}');
    s.updateConnectionField(id, 'path', '/{{uid}}/socket.io');
    connectWithVariables(id, scope);
    expect(socket().url).toBe('https://sio.example.com/tenant-42');
    expect(socket().opts.path).toBe('/42/socket.io');
    expect(conn().namespace).toBe('/tenant-{{uid}}');
    expect(conn().path).toBe('/{{uid}}/socket.io');
  });

  it('warns about unresolved tokens in the namespace and path', () => {
    const s = useSocketIOStore.getState();
    s.updateConnectionField(id, 'namespace', '/{{tenant}}');
    s.updateConnectionField(id, 'path', '/{{mount}}');
    connectWithVariables(id, scope);
    const warning = conn().events.find((e) => String(e.args[0]).startsWith('Unresolved'));
    expect(warning?.args[0]).toBe('Unresolved variables sent literally: {{tenant}}, {{mount}}');
  });

  it('always forces a fresh Manager so per-connection query/auth are never multiplexed away', () => {
    // socket.io-client reuses a cached Manager for a second namespace on the same
    // host unless forceNew is set, silently dropping that connection's options.
    useSocketIOStore.getState().updateConnectionField(id, 'forceNew', false);
    connectWithVariables(id, scope);
    expect(socket().opts.forceNew).toBe(true);
  });

  it('passes reconnection tuning through to the client', () => {
    useSocketIOStore.getState().updateConnectionField(id, 'reconnectionDelayMax', 9_000);
    useSocketIOStore.getState().updateConnectionField(id, 'randomizationFactor', 0.2);
    connectWithVariables(id, scope);
    expect(socket().opts).toMatchObject({ reconnectionDelayMax: 9_000, randomizationFactor: 0.2 });
  });

  it('sends nested JSON auth with {{var}} resolution (SIO-4)', () => {
    const s = useSocketIOStore.getState();
    s.updateConnectionField(id, 'authMode', 'json');
    s.updateConnectionField(
      id,
      'authJson',
      '{"token":"{{secret}}","user":{"id":{{uid}},"admin":true}}'
    );
    connectWithVariables(id, scope);
    expect(socket().opts.auth).toEqual({ token: 's3cr3t', user: { id: 42, admin: true } });
    expect(conn().authJson).toContain('{{secret}}');
  });

  it('resolves {{var}} in extraHeaders, Query-tab params and key-value auth on connect', () => {
    const s = useSocketIOStore.getState();
    s.updateConnectionField(id, 'extraHeaders', [
      { id: 'h', key: 'Authorization', value: 'Bearer {{secret}}', enabled: true },
    ]);
    s.updateConnectionField(id, 'query', [
      { id: 'q', key: 'user', value: '{{uid}}', enabled: true },
    ]);
    s.updateConnectionField(id, 'auth', [
      { id: 'a', key: 'token', value: '{{secret}}', enabled: true },
    ]);
    connectWithVariables(id, scope);
    expect(socket().opts.extraHeaders).toEqual({ Authorization: 'Bearer s3cr3t' });
    expect(socket().opts.query).toEqual({ token: 's3cr3t', user: '42' });
    expect(socket().opts.auth).toEqual({ token: 's3cr3t' });
    // Templates survive in the persisted store.
    expect(conn().extraHeaders[0]?.value).toBe('Bearer {{secret}}');
    expect(conn().query[0]?.value).toBe('{{uid}}');
    expect(conn().auth[0]?.value).toBe('{{secret}}');
  });

  it('warns about unresolved variables in headers and query params', () => {
    const s = useSocketIOStore.getState();
    s.updateConnectionField(id, 'extraHeaders', [
      { id: 'h', key: 'X-Key', value: '{{missingHeader}}', enabled: true },
    ]);
    s.updateConnectionField(id, 'query', [
      { id: 'q', key: 'q', value: '{{missingQuery}}', enabled: true },
    ]);
    connectWithVariables(id, scope);
    const warning = conn().events.find((e) => String(e.args[0]).startsWith('Unresolved'));
    expect(String(warning?.args[0])).toContain('{{missingHeader}}');
    expect(String(warning?.args[0])).toContain('{{missingQuery}}');
  });

  it('blocks connect on invalid auth JSON without leaking secrets', () => {
    const s = useSocketIOStore.getState();
    s.updateConnectionField(id, 'authMode', 'json');
    s.updateConnectionField(id, 'authJson', '{"t": {{secret}} ');
    const out = connectWithVariables(id, scope);
    expect(out.ok).toBe(false);
    expect(sio.FakeSocket.last).toBeUndefined();
    expect(JSON.stringify(conn().events)).not.toContain('s3cr3t');
    expect(conn().status).toBe('disconnected');
  });

  it('rejects a non-object auth payload', () => {
    const s = useSocketIOStore.getState();
    s.updateConnectionField(id, 'authMode', 'json');
    s.updateConnectionField(id, 'authJson', '[1,2]');
    expect(connectWithVariables(id, scope).ok).toBe(false);
  });

  it('surfaces server-requested acks and answers them (SIO-1)', () => {
    connectWithVariables(id, scope);
    const ack = vi.fn();
    socket().fireAny('question', { q: 1 }, ack);
    const row = conn().events.find((e) => e.eventName === 'question')!;
    expect(row.args).toEqual([{ q: 1 }]);
    expect(row.serverAckId).toBeTruthy();
    expect(JSON.stringify(conn().events)).not.toContain('function');

    socketioManager.replyServerAck(id, row.serverAckId!, ['yes', 2]);
    expect(ack).toHaveBeenCalledWith('yes', 2);
    expect(conn().events.find((e) => e.id === row.id)?.serverAckReplied).toBe(true);
    expect(conn().events.at(-1)).toMatchObject({ direction: 'sent', eventName: '<ack reply>' });

    // A second reply is refused — the callback is single-use.
    socketioManager.replyServerAck(id, row.serverAckId!, ['again']);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(conn().events.at(-1)?.args[0]).toMatch(/already answered/);
  });

  it('logs application events named reconnect* (SIO-6)', () => {
    connectWithVariables(id, scope);
    socket().fireAny('reconnect', 'app-level');
    socket().fireAny('reconnect_attempt', 3);
    const names = conn()
      .events.filter((e) => e.direction === 'received')
      .map((e) => e.eventName);
    expect(names).toEqual(['reconnect', 'reconnect_attempt']);
  });

  it('applies volatile / compress modifiers and logs binary as $binary (SIO-5)', () => {
    connectWithVariables(id, scope);
    socketioManager.emit(id, 'bin', [new Uint8Array([1, 2, 3])], false, undefined, {
      volatile: true,
      compress: false,
    });
    expect(socket().emitted.at(-1)?.flags).toEqual(['volatile', 'compress:false']);
    expect(conn().events.at(-1)?.args).toEqual([{ $binary: 'AQID' }]);
  });

  it('honours a configurable ack timeout', () => {
    vi.useFakeTimers();
    try {
      connectWithVariables(id, scope);
      socketioManager.emit(id, 'slow', [], true, undefined, { ackTimeoutMs: 500 });
      vi.advanceTimersByTime(499);
      expect(conn().events.some((e) => e.ackStatus === 'timeout')).toBe(false);
      vi.advanceTimersByTime(1);
      expect(conn().events.some((e) => e.ackStatus === 'timeout')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a desktop ack reply once even when clicked twice while in flight', async () => {
    const platform = await import('@/lib/shared/platform');
    let resolveReply!: (v: { success: boolean }) => void;
    const replyAck = vi.fn(
      () =>
        new Promise<{ success: boolean }>((r) => {
          resolveReply = r;
        })
    );
    const spy = vi
      .spyOn(platform, 'getElectronAPI')
      .mockReturnValue({ socketio: { replyAck } } as never);
    const electron = (socketioManager as unknown as { electronConnections: Set<string> })
      .electronConnections;
    electron.add(id);
    try {
      socketioManager.replyServerAck(id, 'srv-1', ['a']);
      socketioManager.replyServerAck(id, 'srv-1', ['a']);
      expect(replyAck).toHaveBeenCalledTimes(1);
      resolveReply({ success: true });
      await vi.waitFor(() =>
        expect(conn().events.at(-1)).toMatchObject({ eventName: '<ack reply>' })
      );
      expect(conn().events.filter((e) => /Ack reply failed/.test(String(e.args[0])))).toEqual([]);
    } finally {
      electron.delete(id);
      spy.mockRestore();
    }
  });

  it('maps browser socket + manager lifecycle events onto store state', () => {
    connectWithVariables(id, scope);
    const sock = socket();
    sock.listeners.get('connect')?.();
    expect(conn().status).toBe('connected');
    expect(socketioManager.isConnected(id)).toBe(true);
    sock.listeners.get('connect_error')?.(new Error('nope'));
    expect(conn().events.at(-1)).toMatchObject({ eventName: 'connect_error', args: ['nope'] });
    sock.managerListeners.get('reconnect_attempt')?.(2);
    expect(conn().status).toBe('reconnecting');
    expect(conn().reconnectAttemptCount).toBe(2);
    sock.managerListeners.get('reconnect')?.(2);
    expect(conn().events.at(-1)).toMatchObject({ eventName: 'reconnect', args: [{ attempt: 2 }] });
    sock.managerListeners.get('reconnect_failed')?.();
    expect(conn().events.at(-1)).toMatchObject({ eventName: 'reconnect_failed' });
    // A recoverable drop keeps the socket active: the manager will retry, so
    // the status is "reconnecting", never a transient "disconnected".
    sock.listeners.get('disconnect')?.('transport close');
    expect(conn().status).toBe('reconnecting');
    expect(conn().events.at(-1)).toMatchObject({ eventName: 'disconnect' });
    // A server-initiated disconnect deactivates the socket: no retry follows.
    sock.active = false;
    sock.listeners.get('disconnect')?.('io server disconnect');
    expect(conn().status).toBe('disconnected');
  });

  it('stops connecting when server middleware refuses the handshake', () => {
    connectWithVariables(id, scope);
    const sock = socket();
    expect(conn().status).toBe('connecting');
    // socket.io-client deactivates the socket on a CONNECT_ERROR packet: no retry.
    sock.active = false;
    sock.listeners.get('connect_error')?.(new Error('unauthorized'));
    expect(conn().status).toBe('disconnected');
    expect(conn().events.at(-1)).toMatchObject({
      eventName: 'connect_error',
      args: ['unauthorized'],
    });
  });

  it('stops connecting on a transport error when reconnection is off', () => {
    connectWithVariables(id, scope);
    socket().reconnection = false;
    socket().listeners.get('connect_error')?.(new Error('xhr poll error'));
    expect(conn().status).toBe('disconnected');
  });

  it('keeps connecting on a transport error that will be retried', () => {
    connectWithVariables(id, scope);
    socket().listeners.get('connect_error')?.(new Error('xhr poll error'));
    expect(conn().status).toBe('connecting');
  });

  it('leaves "reconnecting" once reconnect attempts are exhausted', () => {
    connectWithVariables(id, scope);
    const sock = socket();
    sock.managerListeners.get('reconnect_attempt')?.(5);
    expect(conn().status).toBe('reconnecting');
    sock.managerListeners.get('reconnect_failed')?.();
    expect(conn().status).toBe('disconnected');
  });

  it('warns that extraHeaders are dropped on the browser websocket transport', () => {
    useSocketIOStore
      .getState()
      .setKv(id, 'extraHeaders', [{ id: 'h', key: 'x-a', value: '1', enabled: true }]);
    connectWithVariables(id, scope);
    expect(conn().events.some((e) => /Custom headers are ignored/.test(String(e.args[0])))).toBe(
      true
    );
  });

  it('refuses to emit while disconnected and resolves acks in time', () => {
    socketioManager.emit(id, 'x', []);
    expect(conn().events.at(-1)?.args[0]).toBe('Cannot emit: socket is not connected');

    connectWithVariables(id, scope);
    socketioManager.emit(id, 'q', ['a'], true);
    const call = socket().emitted.at(-1)!;
    const cb = call.args.at(-1) as (...a: unknown[]) => void;
    cb('pong', new Uint8Array([1]));
    expect(conn().events.at(-1)).toMatchObject({
      direction: 'ack',
      ackStatus: 'ok',
      args: ['pong', { $binary: 'AQ==' }],
    });
    cb('late'); // already resolved — ignored
    expect(conn().events.filter((e) => e.direction === 'ack')).toHaveLength(1);
  });

  it('reports a server ack reply whose callback throws', () => {
    connectWithVariables(id, scope);
    socket().fireAny('q', () => {
      throw new Error('socket closed');
    });
    const row = conn().events.find((e) => e.eventName === 'q')!;
    expect(socketioManager.canReplyServerAck(id, row.serverAckId!)).toBe(true);
    socketioManager.replyServerAck(id, row.serverAckId!, []);
    expect(conn().events.at(-1)?.args[0]).toBe('Ack reply failed: socket closed');
  });

  it('cleanup disconnects every browser socket', () => {
    connectWithVariables(id, scope);
    socketioManager.cleanup();
    expect(socket().connected).toBe(false);
    expect(conn().status).toBe('disconnected');
  });
});
