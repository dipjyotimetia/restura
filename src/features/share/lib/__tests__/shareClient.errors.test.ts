import type { EncryptedEnvelopeV1 } from '@shared/share';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  downloadShareFile,
  openShareLink,
  revokeShare,
  shareAppOrigin,
  uploadShare,
} from '../shareClient';

const id = 'AbCdEfGhIjKlMnOpQrStUvWx';
const envelope = { v: 1, alg: 'A256GCM', iv: 'iv', ct: 'ct' } as EncryptedEnvelopeV1;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const respond = (status: number, body: string | null) =>
  vi.fn().mockResolvedValue(new Response(body, { status }));

describe('uploadShare', () => {
  it('returns the created share with the app origin, and no api when it is the same', async () => {
    const created = { id, deleteToken: 'dt', expiresAt: '2026-12-31T00:00:00.000Z' };
    vi.stubGlobal('fetch', respond(201, JSON.stringify(created)));
    expect(await uploadShare(envelope, '1d')).toEqual({ ...created, origin: shareAppOrigin() });
  });

  it('maps 413 to too-large, keeping the server message when there is one', async () => {
    vi.stubGlobal('fetch', respond(413, JSON.stringify({ error: 'Envelope over 1 MB' })));
    await expect(uploadShare(envelope, '7d')).rejects.toMatchObject({
      code: 'too-large',
      message: 'Envelope over 1 MB',
    });
    vi.stubGlobal('fetch', respond(413, 'not json'));
    await expect(uploadShare(envelope, '7d')).rejects.toMatchObject({
      code: 'too-large',
      message: 'Too large to share.',
    });
  });

  it('maps other statuses to a network error', async () => {
    vi.stubGlobal('fetch', respond(500, JSON.stringify({ error: 123 })));
    await expect(uploadShare(envelope, '7d')).rejects.toMatchObject({
      code: 'network',
      message: 'Share server answered HTTP 500.',
    });
    vi.stubGlobal('fetch', respond(429, JSON.stringify({ error: 'Slow down' })));
    await expect(uploadShare(envelope, '7d')).rejects.toMatchObject({ message: 'Slow down' });
  });

  it('reports an unreachable server', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(uploadShare(envelope, '30d')).rejects.toMatchObject({
      code: 'network',
      message: 'Could not reach the share server.',
    });
  });

  it('desktop without a configured server has no share server', async () => {
    vi.stubGlobal('electron', { isElectron: true });
    await expect(uploadShare(envelope, '7d')).rejects.toMatchObject({ code: 'not-enabled' });
  });
});

describe('revokeShare', () => {
  it.each([404, 410])('treats %s as already revoked', async (status) => {
    vi.stubGlobal('fetch', respond(status, null));
    await expect(revokeShare(shareAppOrigin() as string, id, 't')).resolves.toBeUndefined();
  });

  it('throws on other failures', async () => {
    vi.stubGlobal('fetch', respond(403, JSON.stringify({ error: 'Invalid delete token' })));
    await expect(revokeShare(shareAppOrigin() as string, id, 'bad')).rejects.toMatchObject({
      code: 'network',
      message: 'Invalid delete token',
    });
  });

  it('refuses a link created against a different server', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(revokeShare('https://other.example', id, 't')).rejects.toThrow('different server');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('openShareLink on this server', () => {
  it('reports an unreachable server', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await expect(
      openShareLink({ origin: shareAppOrigin() as string, id, key: 'K'.repeat(43) })
    ).rejects.toMatchObject({ code: 'network', message: 'Could not reach the share server.' });
  });
});

describe('openShareLink on another desktop-fetched server', () => {
  it('surfaces a refused download as a typed share error', async () => {
    const fetchShare = vi.fn(async () => ({ ok: false, error: 'Download failed: HTTP 404.' }));
    vi.stubGlobal('electron', { isElectron: true, deepLinks: { fetchShare } });
    await expect(
      openShareLink({ origin: 'https://other.example', id, key: 'K'.repeat(43) })
    ).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('downloadShareFile', () => {
  it('saves a sanitized file name and revokes the object URL', () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => 'blob:share');
    const revokeObjectURL = vi.fn();
    const original = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clicked.push(this.download);
    });
    try {
      downloadShareFile(envelope, '  My API / v2!! ');
      downloadShareFile(envelope, '***');
      expect(clicked).toEqual(['My-API-v2.restura-share.json', 'collection.restura-share.json']);
      expect(createObjectURL).toHaveBeenCalledTimes(2);
      vi.runAllTimers();
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:share');
    } finally {
      click.mockRestore();
      Object.assign(URL, original);
    }
  });
});
