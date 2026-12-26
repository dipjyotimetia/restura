import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  createShareBundle: vi.fn(),
  uploadShare: vi.fn(),
  downloadShareFile: vi.fn(),
  revokeShare: vi.fn(),
  shareApiOrigin: vi.fn(),
  redactedCount: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@shared/share', async (orig) => ({
  ...(await orig<typeof import('@shared/share')>()),
  createShareBundle: m.createShareBundle,
}));
vi.mock('@shared/sync/prepare-collection', () => ({
  prepareCollectionForSync: () => ({ redactedCount: m.redactedCount() }),
}));
vi.mock('../../lib/shareClient', () => ({
  downloadShareFile: m.downloadShareFile,
  revokeShare: m.revokeShare,
  shareApiOrigin: m.shareApiOrigin,
  uploadShare: m.uploadShare,
}));

import { ShareError } from '@shared/share';
import { toast } from 'sonner';
import { type ShareLinkEntry, useShareLinksStore } from '@/store/useShareLinksStore';
import type { Collection } from '@/types';
import { ShareLinkDialog } from '../ShareLinkDialog';

const collection = (id: string, name: string) =>
  ({ id, name, items: [], variables: [] }) as unknown as Collection;

beforeEach(() => {
  vi.clearAllMocks();
  useShareLinksStore.setState({ links: [] });
  m.createShareBundle.mockResolvedValue({ envelope: { v: 1 }, keyFragment: 'k-a' });
  m.shareApiOrigin.mockReturnValue('https://share.example.com');
  m.redactedCount.mockReturnValue(0);
});

const created = (extra: Record<string, unknown> = {}) => ({
  id: 'share-a',
  origin: 'https://app.example.com',
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  deleteToken: 'del-a',
  ...extra,
});

const storedLink = (): ShareLinkEntry => ({
  id: 'share-old',
  origin: 'https://app.example.com',
  collectionId: 'c-a',
  collectionName: 'Collection A',
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  deleteToken: 'del-old',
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

  it('puts the API origin in the link when the server is not the app origin', async () => {
    const user = userEvent.setup();
    m.uploadShare.mockResolvedValue(created({ api: 'https://api.example.com' }));
    render(<ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /Create link/ }));

    const field = (await screen.findByLabelText('Share link')) as HTMLInputElement;
    expect(field.value).toContain(`a=${encodeURIComponent('https://api.example.com')}`);
  });

  it('exports a share file, shows its key, copies it and closes with Done', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: /Export encrypted share file/ }));

    const field = (await screen.findByLabelText('Decryption key')) as HTMLInputElement;
    expect(field.value).toBe('k-a');
    expect(m.downloadShareFile).toHaveBeenCalledWith({ v: 1 }, 'Collection A');
    expect(m.uploadShare).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Copy key' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe('k-a');

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('says so when the key cannot be copied', async () => {
    const user = userEvent.setup();
    render(<ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Export encrypted share file/ }));
    await screen.findByLabelText('Decryption key');
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));

    await user.click(screen.getByRole('button', { name: 'Copy key' }));

    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Could not copy to the clipboard')
    );
    expect(screen.getByRole('button', { name: 'Copy key' })).toBeInTheDocument();
  });

  it('shows a share error message, and a generic one for anything else', async () => {
    const user = userEvent.setup();
    m.createShareBundle.mockRejectedValueOnce(
      new ShareError('too-large', 'The collection is too large to share.')
    );
    render(<ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /Create link/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The collection is too large to share.'
    );
    expect(screen.getByRole('button', { name: /Create link/ })).toBeEnabled();

    m.uploadShare.mockRejectedValueOnce(new Error('network down'));
    await user.click(screen.getByRole('button', { name: /Create link/ }));
    await vi.waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Could not create the share.')
    );
  });

  it('drops a bundle that finished after the dialog moved to another collection', async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    m.createShareBundle.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const onClose = vi.fn();
    const { rerender } = render(
      <ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={onClose} />
    );

    await user.click(screen.getByRole('button', { name: /Export encrypted share file/ }));
    rerender(<ShareLinkDialog collection={collection('c-b', 'Collection B')} onClose={onClose} />);
    await act(async () => finish({ envelope: { v: 1 }, keyFragment: 'k-a' }));

    expect(m.downloadShareFile).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Decryption key')).toBeNull();
  });

  it('drops an error from a share that failed after the dialog moved on', async () => {
    const user = userEvent.setup();
    let fail: (reason: unknown) => void = () => {};
    m.uploadShare.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const onClose = vi.fn();
    const { rerender } = render(
      <ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={onClose} />
    );

    await user.click(screen.getByRole('button', { name: /Create link/ }));
    await vi.waitFor(() => expect(m.uploadShare).toHaveBeenCalled());
    rerender(<ShareLinkDialog collection={collection('c-b', 'Collection B')} onClose={onClose} />);
    await act(async () => fail(new ShareError('bad-envelope', 'late failure')));

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={onClose} />);

    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('counts one removed secret in the singular and explains a missing share server', () => {
    m.redactedCount.mockReturnValue(1);
    m.shareApiOrigin.mockReturnValue(null);
    render(<ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={vi.fn()} />);

    expect(screen.getByText('1 secret removed.')).toBeInTheDocument();
    expect(screen.getByText(/This app has no share server/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create link/ })).toBeDisabled();
  });

  it('revokes an active link of this collection', async () => {
    const user = userEvent.setup();
    m.revokeShare.mockResolvedValue(undefined);
    useShareLinksStore.setState({ links: [storedLink()] });
    render(<ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Revoke link' }));

    expect(m.revokeShare).toHaveBeenCalledWith('https://app.example.com', 'share-old', 'del-old');
    await vi.waitFor(() => expect(useShareLinksStore.getState().links).toEqual([]));
    expect(toast.success).toHaveBeenCalledWith('Share link revoked');
    expect(screen.queryByRole('button', { name: 'Revoke link' })).toBeNull();
  });

  it.each([
    ['an Error', new Error('server said no'), 'server said no'],
    ['a non-Error value', 'boom', undefined],
  ])(
    'keeps the link and reports a revoke that fails with %s',
    async (_label, reason, description) => {
      const user = userEvent.setup();
      m.revokeShare.mockRejectedValue(reason);
      useShareLinksStore.setState({ links: [storedLink()] });
      render(<ShareLinkDialog collection={collection('c-a', 'Collection A')} onClose={vi.fn()} />);

      await user.click(screen.getByRole('button', { name: 'Revoke link' }));

      await vi.waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Could not revoke the link', { description })
      );
      expect(useShareLinksStore.getState().links).toHaveLength(1);
    }
  );
});
