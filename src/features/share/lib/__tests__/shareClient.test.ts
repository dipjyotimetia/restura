import { createShareBundle } from '@shared/share';
import type { Collection } from '@shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/import-dialog-data', () => ({
  fetchRemoteArtifact: vi.fn(),
}));

import { fetchRemoteArtifact } from '@/components/shared/import-dialog-data';
import { openShareLink, revokeShare, shareServerOrigin, uploadShare } from '../shareClient';

const collection = { id: 'c', name: 'Shared', items: [] } as unknown as Collection;
const id = 'AbCdEfGhIjKlMnOpQrStUvWx';

afterEach(() => {
  vi.unstubAllGlobals();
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
    const origin = shareServerOrigin() as string;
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

  it('maps 410 to an expired error and revokes with the delete token header', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":"gone"}', { status: 410 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const origin = shareServerOrigin() as string;
    await expect(openShareLink({ origin, id, key: 'K'.repeat(43) })).rejects.toMatchObject({
      code: 'expired',
    });
    await revokeShare(origin, id, 'token-1');
    const [, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(init.method).toBe('DELETE');
    expect((init.headers as Record<string, string>)['X-Restura-Delete-Token']).toBe('token-1');
  });
});
