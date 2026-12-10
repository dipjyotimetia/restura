import type { Collection } from '@shared/types';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';

const platform = vi.hoisted(() => ({
  getElectronAPI: vi.fn(),
  isElectron: vi.fn(() => false),
}));

vi.mock('@/lib/shared/platform', () => platform);

import ImportDialog from '../ImportDialog';

const SOURCE = JSON.stringify({
  info: {
    name: 'Deep link preview',
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  item: [],
});

describe('ImportDialog deep links', () => {
  beforeEach(() => {
    useCollectionStore.setState({ collections: [] });
    platform.getElectronAPI.mockReset();
  });

  it('downloads only a preview until the import is confirmed', async () => {
    const fetchImport = vi.fn().mockResolvedValue({ ok: true, text: SOURCE });
    platform.getElectronAPI.mockReturnValue({ deepLinks: { fetchImport } });
    const user = userEvent.setup();
    render(
      <ImportDialog
        open
        onOpenChange={vi.fn()}
        deepLinkSource={{ url: 'https://example.com/collection.json', format: 'postman' }}
      />
    );

    await user.click(screen.getByRole('button', { name: /download preview/i }));
    expect(await screen.findByRole('region', { name: 'Import preview' })).toBeInTheDocument();
    expect(useCollectionStore.getState().collections).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: /confirm import/i }));
    expect(useCollectionStore.getState().collections).toHaveLength(1);
  });

  it('resolves an OpenAPI relative server against the URL it was downloaded from', async () => {
    const spec = JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'Pets', version: '1' },
      servers: [{ url: '/api/v3' }],
      paths: { '/pet': { get: { responses: { '200': { description: 'ok' } } } } },
    });
    platform.getElectronAPI.mockReturnValue({
      deepLinks: { fetchImport: vi.fn().mockResolvedValue({ ok: true, text: spec }) },
    });
    const user = userEvent.setup();
    render(
      <ImportDialog
        open
        onOpenChange={vi.fn()}
        deepLinkSource={{ url: 'https://petstore.example.com/openapi.json', format: 'openapi' }}
      />
    );

    await user.click(screen.getByRole('button', { name: /download preview/i }));
    await user.click(await screen.findByRole('button', { name: /confirm import/i }));
    const [collection] = useCollectionStore.getState().collections;
    expect(collection?.variables?.find((v) => v.key === 'baseUrl')?.value).toBe(
      'https://petstore.example.com/api/v3'
    );
  });

  it('keeps a failed deep-link download out of the store', async () => {
    platform.getElectronAPI.mockReturnValue({
      deepLinks: {
        fetchImport: vi.fn().mockResolvedValue({ ok: false, error: 'remote source blocked' }),
      },
    });
    const user = userEvent.setup();
    render(
      <ImportDialog
        open
        onOpenChange={vi.fn()}
        deepLinkSource={{ url: 'https://example.com/collection.json' }}
      />
    );

    await user.click(screen.getByRole('button', { name: /download preview/i }));
    expect(await screen.findByText('remote source blocked')).toBeInTheDocument();
    expect(useCollectionStore.getState().collections).toHaveLength(0);
  });

  it('does not invoke a deep-link download while Remote URL is selected', async () => {
    const fetchImport = vi.fn();
    platform.getElectronAPI.mockReturnValue({ deepLinks: { fetchImport } });
    const user = userEvent.setup();
    render(
      <ImportDialog
        open
        onOpenChange={vi.fn()}
        deepLinkSource={{ url: 'https://example.com/collection.json' }}
      />
    );

    await user.click(screen.getByRole('button', { name: /^Remote URL/ }));
    await user.click(screen.getByRole('button', { name: /download preview/i }));
    expect(fetchImport).not.toHaveBeenCalled();
  });

  it('leaves a deep link pending when the Electron import bridge is unavailable', async () => {
    platform.getElectronAPI.mockReturnValue(undefined);
    const user = userEvent.setup();
    render(
      <ImportDialog
        open
        onOpenChange={vi.fn()}
        deepLinkSource={{ url: 'https://example.com/request.http', format: 'http' }}
      />
    );

    await user.click(screen.getByRole('button', { name: /download preview/i }));
    expect(screen.queryByRole('region', { name: 'Import preview' })).not.toBeInTheDocument();
    expect(useCollectionStore.getState().collections).toHaveLength(0);
  });
});

describe('ImportDialog share links (ADR 0047)', () => {
  const id = 'AbCdEfGhIjKlMnOpQrStUvWx';

  beforeEach(() => {
    useCollectionStore.setState({ collections: [] });
    platform.getElectronAPI.mockReset();
  });

  it('downloads a restura://share deep link public-only, ignoring the Security settings', async () => {
    const { createShareBundle } = await import('@shared/share');
    const bundle = await createShareBundle({
      id: 'c',
      name: 'Shared',
      items: [],
    } as unknown as Collection);
    const fetchShare = vi
      .fn()
      .mockResolvedValue({ ok: true, text: JSON.stringify(bundle.envelope) });
    platform.getElectronAPI.mockReturnValue({ deepLinks: { fetchShare, fetchImport: vi.fn() } });
    const previous = useSettingsStore.getState().settings;
    useSettingsStore.getState().updateSettings({ allowLocalhost: true, allowPrivateIPs: true });
    try {
      const user = userEvent.setup();
      render(
        <ImportDialog
          open
          onOpenChange={vi.fn()}
          shareSource={{
            parts: { origin: 'https://share.example.com', id, key: bundle.keyFragment },
            source: 'deep-link',
          }}
        />
      );
      await user.click(screen.getByRole('button', { name: /download and decrypt/i }));
      expect(await screen.findByRole('region', { name: 'Import preview' })).toBeInTheDocument();
      expect(fetchShare).toHaveBeenCalledWith(
        `https://share.example.com/api/share/${id}`,
        { allowLocalhost: false, allowPrivateIPs: false },
        'deep-link'
      );
    } finally {
      useSettingsStore.setState({ settings: previous });
    }
  });
});
