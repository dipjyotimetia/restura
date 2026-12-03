// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...a: unknown[]) => unknown>();
vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn) },
}));
vi.mock('../../ipc/ipc-validators', async (orig) => ({
  ...(await orig<typeof import('../../ipc/ipc-validators')>()),
  createValidatedHandler:
    (_c: string, _s: unknown, fn: (i: unknown) => unknown) => (_e: unknown, i: unknown) =>
      fn(i),
}));
vi.mock('../../security/encrypted-key', () => ({
  getOrCreateEncryptedKey: () => {
    throw new Error('credential store: key could not be decrypted');
  },
}));

import { IPC } from '../../../shared/channels';
import { registerStoreHandlerIPC } from '../store-handler';

describe('store handlers with an unopenable store', () => {
  beforeEach(() => {
    handlers.clear();
    registerStoreHandlerIPC();
  });

  it('store:has rejects instead of answering false', async () => {
    await expect(handlers.get(IPC.store.has)?.({}, 'k')).rejects.toThrow(/could not be decrypted/);
  });

  it('store:get rejects instead of answering undefined', async () => {
    await expect(handlers.get(IPC.store.get)?.({}, 'k')).rejects.toThrow(/could not be decrypted/);
  });
});
