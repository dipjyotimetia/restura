import type { FetcherRequest, FetcherResponse } from '@shared/protocol/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, payload: unknown) => Promise<unknown>;
const registered = new Map<string, IpcHandler>();
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => registered.set(channel, fn),
    removeHandler: (channel: string) => registered.delete(channel),
  },
}));

import { IPC } from '../../../shared/channels';
import {
  __setDeepLinkImportDepsForTests,
  registerDeepLinkImportIPC,
} from '../deep-link-import-handler';

const trustedEvent = {
  sender: { id: 3, isDestroyed: () => false, once: vi.fn() },
  senderFrame: { url: 'file:///app/dist/web/index.html' },
};
const SHARE_ID = 'AbCdEfGhIjKlMnOpQrStUvWx';
const ENVELOPE = '{"v":1}';

type Result = { ok: true; text: string } | { ok: false; error: string };
function ipc(channel: string, payload: unknown): Promise<Result> {
  const handler = registered.get(channel);
  if (!handler) throw new Error(`no handler ${channel}`);
  return handler(trustedEvent, payload) as Promise<Result>;
}

let pinnedWith: Array<{ url: string; allowLocalhost: boolean; allowPrivateIPs?: boolean }>;
let status: number;

beforeEach(() => {
  registered.clear();
  pinnedWith = [];
  status = 200;
  __setDeepLinkImportDepsForTests({
    makePinnedFetcher: async (url, options) => {
      pinnedWith.push({ url, ...options });
      return async (_req: FetcherRequest): Promise<FetcherResponse> => ({
        status,
        statusText: '',
        headers: new Headers({ 'content-type': 'application/json' }),
        contentLengthHeader: String(ENVELOPE.length),
        text: async () => ENVELOPE,
        arrayBuffer: async () => new TextEncoder().encode(ENVELOPE).buffer,
      });
    },
  });
  registerDeepLinkImportIPC();
});

afterEach(() => __setDeepLinkImportDepsForTests(null));

const privateShare = `https://192.168.1.20:8443/api/share/${SHARE_ID}`;
const localShare = `http://localhost:8080/api/share/${SHARE_ID}`;
const open = { allowLocalhost: true, allowPrivateIPs: true };
const closed = { allowLocalhost: false, allowPrivateIPs: false };

describe('share download (desktop, ADR 0047)', () => {
  it('downloads from a private-network share server when Security settings allow it', async () => {
    expect(await ipc(IPC.deepLink.fetchShare, { url: privateShare, network: open })).toMatchObject({
      ok: true,
      text: ENVELOPE,
    });
    // Through the DNS-pinned guard, with the user's settings.
    expect(pinnedWith).toEqual([
      { url: privateShare, allowLocalhost: true, allowPrivateIPs: true },
    ]);
  });

  it('downloads from a localhost share server over http when localhost is allowed', async () => {
    const result = await ipc(IPC.deepLink.fetchShare, {
      url: localShare,
      network: { allowLocalhost: true, allowPrivateIPs: false },
    });
    expect(result).toMatchObject({ ok: true, text: ENVELOPE });
  });

  it('refuses private and loopback share servers when the settings do not allow them', async () => {
    for (const url of [privateShare, localShare]) {
      const result = await ipc(IPC.deepLink.fetchShare, { url, network: closed });
      expect(result.ok).toBe(false);
    }
    expect(pinnedWith).toEqual([]);
  });

  it('keeps a restura://share deep link public-HTTPS-only even when the settings allow more', async () => {
    for (const url of [privateShare, localShare]) {
      const result = await ipc(IPC.deepLink.fetchShare, {
        url,
        network: open,
        source: 'deep-link',
      });
      expect(result.ok).toBe(false);
    }
    expect(pinnedWith).toEqual([]);
    const publicShare = `https://share.example.com/api/share/${SHARE_ID}`;
    expect(
      await ipc(IPC.deepLink.fetchShare, { url: publicShare, network: open, source: 'deep-link' })
    ).toMatchObject({ ok: true, text: ENVELOPE });
    expect(pinnedWith).toEqual([
      { url: publicShare, allowLocalhost: false, allowPrivateIPs: false },
    ]);
    // A link the user pasted keeps the settings.
    expect(
      await ipc(IPC.deepLink.fetchShare, { url: privateShare, network: open, source: 'user' })
    ).toMatchObject({ ok: true });
  });

  it('only fetches a share ciphertext path, never an arbitrary URL', async () => {
    for (const url of [
      'https://192.168.1.20:8443/admin',
      `https://192.168.1.20:8443/api/share/${SHARE_ID}?x=1`,
      `https://192.168.1.20:8443/api/share/${SHARE_ID}/more`,
      `https://user:pw@192.168.1.20/api/share/${SHARE_ID}`,
      `http://169.254.169.254/api/share/${SHARE_ID}`,
    ]) {
      const result = await ipc(IPC.deepLink.fetchShare, { url, network: open });
      expect(result.ok).toBe(false);
    }
    expect(pinnedWith).toEqual([]);
  });

  it('reports a share-server status so the renderer can map it (410 → expired)', async () => {
    status = 410;
    expect(await ipc(IPC.deepLink.fetchShare, { url: privateShare, network: open })).toEqual({
      ok: false,
      error: 'Remote import failed with HTTP 410.',
    });
  });

  it('leaves the generic deep-link import public-only', async () => {
    const result = await ipc(IPC.deepLink.fetchImport, { url: privateShare });
    expect(result.ok).toBe(false);
    expect(pinnedWith).toEqual([]);
  });
});
