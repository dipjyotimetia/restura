// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  handle: vi.fn(),
  gitSync: vi.fn(async () => ({ status: 'synced' })),
  gitSetRemote: vi.fn(async () => ({ remote: 'origin' })),
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/nonexistent') },
  dialog: {},
  ipcMain: { handle: h.handle, removeHandler: vi.fn() },
  shell: {},
}));

vi.mock('../../handlers/git-sync-handler', () => ({
  gitSync: h.gitSync,
  gitSetRemote: h.gitSetRemote,
}));

import { IPC } from '../../../shared/channels';
import { registerGitHandlerIPC } from '../../handlers/git-handler';
import {
  __resetCollectionSyncGateForTests,
  assertCollectionSyncAllowed,
  COLLECTION_SYNC_OFF_CODE,
  CollectionSyncDisabledError,
  getCollectionSyncGate,
  isCollectionSyncAllowed,
  onCollectionSyncGateClosed,
  registerCollectionSyncGateIPC,
  setCollectionSyncGate,
} from '../collection-sync-gate';

const trusted = {
  sender: { id: 11 },
  senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
};

function handler(channel: string) {
  const entry = h.handle.mock.calls.findLast(([c]) => c === channel);
  if (!entry) throw new Error(`${channel} not registered`);
  return entry[1] as (event: unknown, ...args: unknown[]) => Promise<unknown>;
}

beforeEach(() => {
  __resetCollectionSyncGateForTests();
  h.handle.mockClear();
  h.gitSync.mockClear();
  h.gitSetRemote.mockClear();
});

describe('collection sync gate (main)', () => {
  it('is closed by default', () => {
    expect(getCollectionSyncGate()).toEqual({ optIn: false, flag: false });
    expect(isCollectionSyncAllowed('optIn')).toBe(false);
    expect(isCollectionSyncAllowed('flag')).toBe(false);
  });

  it("'optIn' needs the opt-in and the kill switch; 'flag' needs only the kill switch", () => {
    setCollectionSyncGate({ optIn: true, flag: false });
    expect(isCollectionSyncAllowed('optIn')).toBe(false);
    expect(isCollectionSyncAllowed('flag')).toBe(false);
    setCollectionSyncGate({ optIn: false, flag: true });
    expect(isCollectionSyncAllowed('optIn')).toBe(false);
    expect(isCollectionSyncAllowed('flag')).toBe(true);
    setCollectionSyncGate({ optIn: true, flag: true });
    expect(isCollectionSyncAllowed('optIn')).toBe(true);
  });

  it('assertCollectionSyncAllowed throws a typed, user-facing error', () => {
    let optInError: CollectionSyncDisabledError | undefined;
    try {
      assertCollectionSyncAllowed('optIn');
    } catch (error) {
      optInError = error as CollectionSyncDisabledError;
    }
    expect(optInError).toBeInstanceOf(CollectionSyncDisabledError);
    expect(optInError?.code).toBe(COLLECTION_SYNC_OFF_CODE);
    expect(optInError?.message).toBe(
      'Collection sync is turned off. Turn it on in Settings → General → Collection sync and sharing.'
    );
    setCollectionSyncGate({ optIn: true, flag: false });
    expect(() => assertCollectionSyncAllowed('flag')).toThrow(/Collection sync is turned off/);
    setCollectionSyncGate({ optIn: false, flag: true });
    expect(() => assertCollectionSyncAllowed('flag')).not.toThrow();
  });

  it("notifies close listeners only when 'optIn' sync goes from allowed to refused", () => {
    const closed = vi.fn();
    const stop = onCollectionSyncGateClosed(closed);
    setCollectionSyncGate({ optIn: true, flag: false });
    expect(closed).not.toHaveBeenCalled();
    setCollectionSyncGate({ optIn: true, flag: true });
    setCollectionSyncGate({ optIn: true, flag: true });
    expect(closed).not.toHaveBeenCalled();
    setCollectionSyncGate({ optIn: true, flag: false });
    expect(closed).toHaveBeenCalledTimes(1);
    setCollectionSyncGate({ optIn: true, flag: true });
    setCollectionSyncGate({ optIn: false, flag: true });
    expect(closed).toHaveBeenCalledTimes(2);
    stop();
    setCollectionSyncGate({ optIn: true, flag: true });
    setCollectionSyncGate({ optIn: false, flag: false });
    expect(closed).toHaveBeenCalledTimes(2);
  });

  describe('collection-sync:set-gate IPC', () => {
    beforeEach(() => registerCollectionSyncGateIPC());

    it('uses the registry channel', () => {
      expect(IPC.collectionSync.setGate).toBe('collection-sync:set-gate');
    });

    it('sets the gate from a trusted renderer', async () => {
      await expect(
        handler(IPC.collectionSync.setGate)(trusted, { optIn: true, flag: true })
      ).resolves.toEqual({ ok: true });
      expect(getCollectionSyncGate()).toEqual({ optIn: true, flag: true });
    });

    it('rejects a malformed payload and leaves the gate closed', async () => {
      const set = handler(IPC.collectionSync.setGate);
      await expect(set(trusted, { optIn: 'yes', flag: true })).rejects.toThrow();
      await expect(set(trusted, { optIn: true })).rejects.toThrow();
      await expect(set(trusted, { optIn: true, flag: true, extra: 1 })).rejects.toThrow();
      expect(getCollectionSyncGate()).toEqual({ optIn: false, flag: false });
    });

    it('rejects an untrusted sender', async () => {
      const untrusted = { sender: { id: 12 }, senderFrame: { url: 'https://evil.example' } };
      await expect(
        handler(IPC.collectionSync.setGate)(untrusted, { optIn: true, flag: true })
      ).rejects.toThrow(/untrusted/i);
      expect(getCollectionSyncGate()).toEqual({ optIn: false, flag: false });
    });

    it('is rate limited per renderer', async () => {
      const set = handler(IPC.collectionSync.setGate);
      const flood = { ...trusted, sender: { id: 99 } };
      const results = await Promise.allSettled(
        Array.from({ length: 200 }, () => set(flood, { optIn: true, flag: true }))
      );
      expect(results.some((r) => r.status === 'rejected')).toBe(true);
    });
  });
});

describe('git Sync and set-remote are gated on the kill switch only', () => {
  beforeEach(() => registerGitHandlerIPC());

  const sync = () => handler(IPC.git.sync)(trusted, { directoryPath: '/repo' });
  const setRemote = () =>
    handler(IPC.git.setRemote)(trusted, {
      directoryPath: '/repo',
      url: 'https://git.example.com/acme/r.git',
    });

  it('refuses with a typed error while the kill switch is off, even when opted in', async () => {
    setCollectionSyncGate({ optIn: true, flag: false });
    await expect(sync()).resolves.toMatchObject({
      ok: false,
      code: COLLECTION_SYNC_OFF_CODE,
      error: expect.stringMatching(/Collection sync is turned off/),
    });
    await expect(setRemote()).resolves.toMatchObject({ ok: false, code: COLLECTION_SYNC_OFF_CODE });
    expect(h.gitSync).not.toHaveBeenCalled();
    expect(h.gitSetRemote).not.toHaveBeenCalled();
  });

  it('runs with the kill switch on, without the folder-sync opt-in', async () => {
    setCollectionSyncGate({ optIn: false, flag: true });
    await expect(sync()).resolves.toMatchObject({ ok: true });
    await expect(setRemote()).resolves.toMatchObject({ ok: true });
    expect(h.gitSync).toHaveBeenCalledTimes(1);
    expect(h.gitSetRemote).toHaveBeenCalledTimes(1);
  });
});
