// @vitest-environment node
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() }, webContents: {} }));

import { endClient } from '../handlers/mqtt-handler';

describe('mqtt endClient', () => {
  it('leaves an error sink so a late connack-timeout error is not uncaught', async () => {
    const client = Object.assign(new EventEmitter(), {
      end: vi.fn((_force: boolean, _opts: unknown, cb: () => void) => cb()),
    });
    client.on('close', () => {});
    const entry = { client, pendingRequests: new Map() } as unknown as Parameters<
      typeof endClient
    >[0];
    await endClient(entry);
    expect(client.listenerCount('close')).toBe(0);
    expect(() => client.emit('error', new Error('connack timeout'))).not.toThrow();
  });
});
