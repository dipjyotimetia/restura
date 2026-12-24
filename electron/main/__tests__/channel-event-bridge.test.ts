// @vitest-environment node

import type { EventEmitter as EventEmitterType } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

// Back the mocked ipcRenderer with a real EventEmitter so on/removeListener/emit
// behave exactly like Electron's (identity-based removal) — that's the property
// the bridge's wrapper registry has to get right.
const { ee } = vi.hoisted(() => {
  const { EventEmitter } = require('node:events');
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return { ee: emitter as EventEmitterType };
});

vi.mock('electron', () => ({
  ipcRenderer: {
    on: (channel: string, listener: (...a: unknown[]) => void) => ee.on(channel, listener),
    removeListener: (channel: string, listener: (...a: unknown[]) => void) =>
      ee.removeListener(channel, listener),
    removeAllListeners: (channel: string) => ee.removeAllListeners(channel),
  },
}));

import { addWrappedListener, channelEventBridge } from '../handlers/channel-event-bridge';

const grpc = channelEventBridge('grpc:');

/** What contextBridge does: every crossing hands the preload a new function. */
const crossing =
  (cb: (...args: unknown[]) => void) =>
  (...args: unknown[]) =>
    cb(...args);

describe('channelEventBridge', () => {
  it('delivers events to a subscribed callback', () => {
    const ch = 'grpc:data:deliver';
    const cb = vi.fn();
    grpc.on(ch, cb);
    ee.emit(ch, {}, { n: 1 });
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith({ n: 1 });
  });

  it('unsubscribes exactly its own listener, whatever identity the callback arrived with', () => {
    const ch = 'grpc:data:remove';
    const cb = vi.fn();
    const other = vi.fn();
    const stop = grpc.on(ch, crossing(cb));
    grpc.on(ch, crossing(other));
    stop();
    stop();
    ee.emit(ch, {}, { n: 1 });
    expect(cb).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledTimes(1);
    expect(ee.listenerCount(ch)).toBe(1);
  });

  it('does not stack listeners across reconnects on a stable channel', () => {
    const ch = 'grpc:data:rerun';
    const cb = vi.fn();
    for (let i = 0; i < 20; i++) grpc.on(ch, crossing(cb))();
    grpc.on(ch, crossing(cb));
    ee.emit(ch, {}, 'x');
    expect(cb).toHaveBeenCalledTimes(1);
    expect(ee.listenerCount(ch)).toBe(1);
  });

  it('offers no removal by callback, which cannot work across contextBridge', () => {
    expect(grpc).not.toHaveProperty('removeListener');
  });

  it('ignores channels outside the prefix allowlist', () => {
    const stop = grpc.on('ws:message:1', vi.fn());
    expect(ee.listenerCount('ws:message:1')).toBe(0);
    expect(stop).not.toThrow();
  });

  it('removeAllListeners detaches everything on the channel', () => {
    const ch = 'grpc:data:all';
    grpc.on(ch, vi.fn());
    grpc.on(ch, vi.fn());
    grpc.removeAllListeners(ch);
    expect(ee.listenerCount(ch)).toBe(0);
  });

  it('keeps separate protocol prefixes independent', () => {
    const wsCb = vi.fn();
    const stop = channelEventBridge('ws:').on('ws:message:7', wsCb);
    ee.emit('ws:message:7', {}, 'hi');
    expect(wsCb).toHaveBeenCalledWith('hi');
    stop();
    ee.emit('ws:message:7', {}, 'bye');
    expect(wsCb).toHaveBeenCalledTimes(1);
  });
});

describe('addWrappedListener (generic preload bridge)', () => {
  it('strips the IpcRendererEvent argument before invoking the callback', () => {
    const ch = 'app:event-args';
    const cb = vi.fn();
    const stop = addWrappedListener(ch, cb);
    ee.emit(ch, { sender: 'fake-event' }, 'payload', 2);
    expect(cb).toHaveBeenCalledWith('payload', 2);
    stop();
    expect(ee.listenerCount(ch)).toBe(0);
  });
});
