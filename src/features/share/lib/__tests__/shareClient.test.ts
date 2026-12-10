import { createShareBundle } from '@shared/share';
import type { Collection } from '@shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/import-dialog-data', () => ({
  fetchRemoteArtifact: vi.fn(),
}));

import { fetchRemoteArtifact } from '@/components/shared/import-dialog-data';
import {
  openShareLink,
  revokeShare,
  shareApiOrigin,
  shareAppOrigin,
  uploadShare,
} from '../shareClient';

const collection = { id: 'c', name: 'Shared', items: [] } as unknown as Collection;
const id = 'AbCdEfGhIjKlMnOpQrStUvWx';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.mocked(fetchRemoteArtifact).mockReset();
});

describe('shareClient', () => {
  it('uploads to this server and surfaces 501 as "not enabled"', async () => {
    const bundle = await createShareBundle(collection);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: 'sharing not enabled' }), { status: 501 })
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(uploadShare(bundle.envelope, '7d')).rejects.toMatchObject({
      code: 'not-enabled',
      message: 'Sharing is not enabled on this server.',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/share');
    // The key never leaves: the body is the envelope + ttl only.
    expect(Object.keys(JSON.parse(String(init.body))).sort()).toEqual(['envelope', 'ttl']);
    expect(String(init.body)).not.toContain(bundle.keyFragment);
  });

  it('opens a same-origin link with a direct fetch that carries no key', async () => {
    const bundle = await createShareBundle(collection);
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(bundle.envelope)));
    vi.stubGlobal('fetch', fetchMock);
    const origin = shareAppOrigin() as string;
    const yaml = await openShareLink({ origin, id, key: bundle.keyFragment });
    expect(yaml).toContain('Shared');
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/share/${id}`);
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(bundle.keyFragment);
  });

  it('opens a link on another server through the guarded remote import', async () => {
    const bundle = await createShareBundle(collection);
    vi.mocked(fetchRemoteArtifact).mockResolvedValue(JSON.stringify(bundle.envelope));
    const yaml = await openShareLink({
      origin: 'https://share.example.com',
      id,
      key: bundle.keyFragment,
    });
    expect(yaml).toContain('Shared');
    expect(fetchRemoteArtifact).toHaveBeenCalledWith(`https://share.example.com/api/share/${id}`);
  });

  it('desktop: opens a LAN / localhost share through the settings-aware share download', async () => {
    const bundle = await createShareBundle(collection);
    const fetchShare = vi
      .fn()
      .mockResolvedValue({ ok: true, text: JSON.stringify(bundle.envelope) });
    const fetchImport = vi.fn();
    vi.stubGlobal('electron', { isElectron: true, deepLinks: { fetchShare, fetchImport } });
    const { useSettingsStore } = await import('@/store/useSettingsStore');
    const previous = useSettingsStore.getState().settings;
    useSettingsStore.getState().updateSettings({ allowLocalhost: true, allowPrivateIPs: true });
    try {
      const yaml = await openShareLink({
        origin: 'https://192.168.1.20:8443',
        id,
        key: bundle.keyFragment,
      });
      expect(yaml).toContain('Shared');
      expect(fetchShare).toHaveBeenCalledWith(
        `https://192.168.1.20:8443/api/share/${id}`,
        { allowLocalhost: true, allowPrivateIPs: true },
        'user'
      );
      expect(fetchImport).not.toHaveBeenCalled();
      expect(fetchRemoteArtifact).not.toHaveBeenCalled();
      expect(JSON.stringify(fetchShare.mock.calls)).not.toContain(bundle.keyFragment);

      // A refusal keeps its share error type (410 → expired).
      fetchShare.mockResolvedValueOnce({ ok: false, error: 'Remote import failed with HTTP 410.' });
      await expect(
        openShareLink({ origin: 'https://192.168.1.20:8443', id, key: bundle.keyFragment })
      ).rejects.toMatchObject({ code: 'expired' });
    } finally {
      useSettingsStore.setState({ settings: previous });
    }
  });

  it('desktop: a restura://share deep link stays public-HTTPS-only whatever the Security settings', async () => {
    const bundle = await createShareBundle(collection);
    const fetchShare = vi
      .fn()
      .mockResolvedValue({ ok: true, text: JSON.stringify(bundle.envelope) });
    vi.stubGlobal('electron', {
      isElectron: true,
      deepLinks: { fetchShare, fetchImport: vi.fn() },
    });
    const { useSettingsStore } = await import('@/store/useSettingsStore');
    const previous = useSettingsStore.getState().settings;
    useSettingsStore.getState().updateSettings({ allowLocalhost: true, allowPrivateIPs: true });
    try {
      const parts = { origin: 'https://share.example.com', id, key: bundle.keyFragment };
      expect(await openShareLink(parts, 'deep-link')).toContain('Shared');
      expect(fetchShare).toHaveBeenLastCalledWith(
        `https://share.example.com/api/share/${id}`,
        { allowLocalhost: false, allowPrivateIPs: false },
        'deep-link'
      );
      // The same link pasted by the user keeps the Security settings.
      await openShareLink(parts);
      expect(fetchShare).toHaveBeenLastCalledWith(
        `https://share.example.com/api/share/${id}`,
        { allowLocalhost: true, allowPrivateIPs: true },
        'user'
      );
    } finally {
      useSettingsStore.setState({ settings: previous });
    }
  });

  it('maps 410 to an expired error and revokes with the delete token header', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":"gone"}', { status: 410 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const origin = shareAppOrigin() as string;
    await expect(openShareLink({ origin, id, key: 'K'.repeat(43) })).rejects.toMatchObject({
      code: 'expired',
    });
    await revokeShare(origin, id, 'token-1');
    const [, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(init.method).toBe('DELETE');
    expect((init.headers as Record<string, string>)['X-Restura-Delete-Token']).toBe('token-1');
  });

  describe('with a split API (VITE_WORKER_URL set)', () => {
    it('links to the app origin and carries the API origin as a=', async () => {
      vi.stubEnv('VITE_WORKER_URL', 'https://api.example.com');
      const bundle = await createShareBundle(collection);
      const fetchMock = vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ id, deleteToken: 't', expiresAt: '2030-01-01T00:00:00.000Z' }),
            { status: 201 }
          )
        );
      vi.stubGlobal('fetch', fetchMock);
      const created = await uploadShare(bundle.envelope, '1d');
      expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.example.com/api/share');
      expect(created.origin).toBe(window.location.origin);
      expect(created.api).toBe('https://api.example.com');
      expect(shareApiOrigin()).toBe('https://api.example.com');
    });

    it('opens an own-origin link through the configured API, not the page origin', async () => {
      vi.stubEnv('VITE_WORKER_URL', 'https://api.example.com');
      const bundle = await createShareBundle(collection);
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(bundle.envelope)));
      vi.stubGlobal('fetch', fetchMock);
      await openShareLink({
        origin: window.location.origin,
        api: 'https://api.example.com',
        id,
        key: bundle.keyFragment,
      });
      expect(fetchMock.mock.calls[0]?.[0]).toBe(`https://api.example.com/api/share/${id}`);
    });

    it('opens another instance via its a= API origin through the guarded download', async () => {
      vi.stubEnv('VITE_WORKER_URL', 'https://api.example.com');
      const bundle = await createShareBundle(collection);
      vi.mocked(fetchRemoteArtifact).mockResolvedValue(JSON.stringify(bundle.envelope));
      await openShareLink({
        origin: 'https://other.example.org',
        api: 'https://api.other.example.org',
        id,
        key: bundle.keyFragment,
      });
      expect(fetchRemoteArtifact).toHaveBeenCalledWith(
        `https://api.other.example.org/api/share/${id}`
      );
    });

    it('keeps the error type for another instance (410 → expired)', async () => {
      vi.mocked(fetchRemoteArtifact).mockRejectedValue(
        new Error('Remote import failed with HTTP 410.')
      );
      await expect(
        openShareLink({ origin: 'https://other.example.org', id, key: 'K'.repeat(43) })
      ).rejects.toMatchObject({ code: 'expired' });
    });
  });
});
