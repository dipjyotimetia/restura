import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  createShareBundle: vi.fn(),
  uploadShare: vi.fn(),
}));

vi.mock('@shared/share', async (orig) => ({
  ...(await orig<typeof import('@shared/share')>()),
  createShareBundle: m.createShareBundle,
}));
vi.mock('@shared/sync/prepare-collection', () => ({
  prepareCollectionForSync: () => ({ redactedCount: 0 }),
}));
vi.mock('../../lib/shareClient', () => ({
  downloadShareFile: vi.fn(),
  revokeShare: vi.fn(),
  shareApiOrigin: () => 'https://share.example.com',
  uploadShare: m.uploadShare,
}));

import { useShareLinksStore } from '@/store/useShareLinksStore';
import type { Collection } from '@/types';
import { ShareLinkDialog } from '../ShareLinkDialog';

const collection = (id: string, name: string) =>
  ({ id, name, items: [], variables: [] }) as unknown as Collection;

beforeEach(() => {
  vi.clearAllMocks();
  useShareLinksStore.setState({ links: [] });
  m.createShareBundle.mockResolvedValue({ envelope: { v: 1 }, keyFragment: 'k-a' });
});

describe('ShareLinkDialog', () => {
  it('never shows a link that finished after the dialog moved to another collection', async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    m.uploadShare.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const a = collection('c-a', 'Collection A');
    const b = collection('c-b', 'Collection B');
    const onClose = vi.fn();
    const { rerender } = render(<ShareLinkDialog collection={a} onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: /Create link/ }));
    await vi.waitFor(() => expect(m.uploadShare).toHaveBeenCalled());

    rerender(<ShareLinkDialog collection={null} onClose={onClose} />);
    rerender(<ShareLinkDialog collection={b} onClose={onClose} />);
    await act(async () => {
      finish({
        id: 'share-a',
        origin: 'https://app.example.com',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        deleteToken: 'del-a',
      });
    });

    expect(screen.queryByLabelText('Share link')).toBeNull();
    expect(screen.getByRole('button', { name: /Create link/ })).toBeEnabled();
    // A's link is still recorded under A, so it can be revoked there.
    expect(useShareLinksStore.getState().links).toEqual([
      expect.objectContaining({ id: 'share-a', collectionId: 'c-a', deleteToken: 'del-a' }),
    ]);
  });

  it('shows the link of a share that finished while its collection is shown', async () => {
    const user = userEvent.setup();
    m.uploadShare.mockResolvedValue({
      id: 'share-a',
      origin: 'https://app.example.com',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      deleteToken: 'del-a',
    });
    render(<ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /Create link/ }));

    const field = (await screen.findByLabelText('Share link')) as HTMLInputElement;
    expect(field.value).toContain('share-a');
  });
});
