import { socketioChannels } from '@shared/socketio-constants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (payload?: unknown) => void;

const api = vi.hoisted(() => {
  const listeners = new Map<string, Listener>();
  const socketio = {
    connect: vi.fn(
      async (_cfg: unknown) => ({ success: true }) as { success: boolean; error?: string }
    ),
    emit: vi.fn(async (_cfg: unknown) => ({ success: true })),
    replyAck: vi.fn(async (_cfg: unknown) => ({ success: true })),
    disconnect: vi.fn(async (_cfg: unknown) => ({ success: true })),
    on: vi.fn((ch: string, cb: Listener) => {
      listeners.set(ch, cb);
    }),
    removeListener: vi.fn(),
    removeAllListeners: vi.fn((ch: string) => {
      listeners.delete(ch);
    }),
  };
  return { listeners, socketio };
});

vi.mock('@/lib/shared/platform', () => ({
  isElectron: () => true,
  getElectronAPI: () => ({ socketio: api.socketio }),
}));

import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import { socketioManager } from '../socketioManager';

const fire = (channel: string, payload?: unknown) => {
  const cb = api.listeners.get(channel);
  if (!cb) throw new Error(`no listener on ${channel}`);
  cb(payload);
};

describe('socketioManager attempts, ack settlement and coalescing', () => {
  let id: string;
  const conn = () => useSocketIOStore.getState().connections[id]!;

  beforeEach(() => {
    api.listeners.clear();
    for (const fn of Object.values(api.socketio)) fn.mockClear();
    api.socketio.connect.mockImplementation(async () => ({ success: true }));
    id = useSocketIOStore.getState().createConnection('https://sio.example.com');
  });

  afterEach(() => {
    socketioManager.disconnect(id);
    useSocketIOStore.getState().removeConnection(id);
  });

  it('T-1: a stale connect failure does not unbind or disconnect the newer attempt', async () => {
    let failFirst: (v: { success: boolean; error?: string }) => void = () => {};
    api.socketio.connect.mockImplementationOnce(
      () => new Promise((resolve) => (failFirst = resolve))
    );
    socketioManager.connect(id);
    socketioManager.disconnect(id);
    api.socketio.connect.mockImplementationOnce(() => new Promise(() => {}));
    socketioManager.connect(id);
    expect(conn().status).toBe('connecting');

    failFirst({ success: false, error: 'dns failure' });
    await Promise.resolve();
    await Promise.resolve();

    expect(conn().status).toBe('connecting');
    expect(api.listeners.has(socketioChannels.open(id))).toBe(true);
    expect(conn().events.some((e) => JSON.stringify(e.args).includes('dns failure'))).toBe(false);
  });

  it('T-1: a stale connect success after Disconnect closes the orphaned socket in main', async () => {
    let succeedFirst: (v: { success: boolean }) => void = () => {};
    api.socketio.connect.mockImplementationOnce(
      () => new Promise((resolve) => (succeedFirst = resolve))
    );
    socketioManager.connect(id);
    socketioManager.disconnect(id);
    expect(api.socketio.disconnect).toHaveBeenCalledTimes(1);

    succeedFirst({ success: true });
    await vi.waitFor(() => expect(api.socketio.disconnect).toHaveBeenCalledTimes(2));
  });

  it('T-7: pending acks settle as timeout when the connection is disconnected', () => {
    socketioManager.connect(id);
    fire(socketioChannels.open(id), { socketId: 's1' });
    socketioManager.emit(id, 'ping', [1], true);
    const sent = conn().events.find((e) => e.direction === 'sent')!;
    expect(sent.ackStatus).toBeUndefined();

    socketioManager.disconnect(id);

    const after = conn().events.find((e) => e.id === sent.id)!;
    expect(after.ackStatus).toBe('timeout');
    expect(conn().events.some((e) => e.direction === 'ack' && e.ackId === sent.ackId)).toBe(true);
  });

  it('T-8: inbound events are coalesced, ordered before later lifecycle rows', () => {
    socketioManager.connect(id);
    fire(socketioChannels.open(id), { socketId: 's1' });
    const received = () => conn().events.filter((e) => e.direction === 'received');

    for (let i = 0; i < 3; i++) {
      fire(socketioChannels.event(id), { eventName: 'tick', args: [i] });
    }
    expect(received()).toHaveLength(0);

    fire(socketioChannels.close(id), { reason: 'transport close', willReconnect: false });

    const rows = conn().events.map((e) => (e.direction === 'received' ? 'r' : e.eventName));
    expect(rows.slice(-4)).toEqual(['r', 'r', 'r', 'disconnect']);
  });

  it('T-8: buffered events are delivered when the connection is torn down', () => {
    socketioManager.connect(id);
    fire(socketioChannels.event(id), { eventName: 'tick', args: [1] });
    socketioManager.disconnect(id);
    expect(conn().events.filter((e) => e.direction === 'received')).toHaveLength(1);
  });
});
