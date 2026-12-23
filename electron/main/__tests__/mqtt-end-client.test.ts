// @vitest-environment node
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() }, webContents: {} }));

import { MQTT_GRACEFUL_END_TIMEOUT_MS } from '../handlers/mqtt/end-client';
import { PendingOps } from '../handlers/mqtt/pending-ops';
import { endClient } from '../handlers/mqtt-handler';

describe('mqtt endClient', () => {
  it('leaves an error sink so a late connack-timeout error is not uncaught', async () => {
    const client = Object.assign(new EventEmitter(), {
      end: vi.fn((_force: boolean, _opts: unknown, cb: () => void) => cb()),
    });
    client.on('close', () => {});
    const entry = {
      client,
      pendingRequests: new Map(),
      pendingOps: new PendingOps(),
    } as unknown as Parameters<typeof endClient>[0];
    await endClient(entry);
    expect(client.listenerCount('close')).toBe(0);
    expect(() => client.emit('error', new Error('connack timeout'))).not.toThrow();
  });

  it('bounds a graceful end that never completes (unacked QoS 1/2 on a dead link)', async () => {
    vi.useFakeTimers();
    try {
      const destroy = vi.fn();
      // end(false) waits for 'outgoingEmpty', which never comes here.
      const client = Object.assign(new EventEmitter(), {
        connected: true,
        stream: { destroy },
        end: vi.fn(),
      });
      const entry = {
        client,
        pendingRequests: new Map(),
        pendingOps: new PendingOps(),
      } as unknown as Parameters<typeof endClient>[0];
      let done = false;
      const ending = endClient(entry, false).then(() => {
        done = true;
      });
      expect(client.end).toHaveBeenCalledWith(false, undefined, expect.any(Function));
      await vi.advanceTimersByTimeAsync(MQTT_GRACEFUL_END_TIMEOUT_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await ending;
      expect(done).toBe(true);
      expect(destroy).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends forcibly when the link is already down (no DISCONNECT can be sent)', async () => {
    const client = Object.assign(new EventEmitter(), {
      connected: false,
      end: vi.fn((_force: boolean, _opts: unknown, cb: () => void) => cb()),
    });
    const entry = {
      client,
      pendingRequests: new Map(),
      pendingOps: new PendingOps(),
    } as unknown as Parameters<typeof endClient>[0];
    await endClient(entry, false);
    expect(client.end).toHaveBeenCalledWith(true, undefined, expect.any(Function));
  });
});
