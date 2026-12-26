import type { Collection } from '@shared/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';
import { BlankedSecretsNotice } from '../BlankedSecretsNotice';
import { DisconnectedBindingsCleanup } from '../DisconnectedBindingsCleanup';

const h = vi.hoisted(() => ({
  opened: [] as string[],
  find: vi.fn(),
  remove: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('@/features/collections/lib/openCollectionItem', () => ({
  openCollectionItem: (item: { id: string }) => {
    h.opened.push(item.id);
    return true;
  },
}));
vi.mock('../s3SyncService', () => ({
  findDisconnectedBindings: h.find,
  removeDisconnectedBindings: h.remove,
}));

describe('BlankedSecretsNotice', () => {
  beforeEach(() => {
    h.opened.length = 0;
    useCollectionStore.setState({
      collections: [
        {
          id: 'col-1',
          name: 'Team',
          items: [
            {
              id: 'f1',
              name: 'Auth',
              type: 'folder',
              items: [{ id: 'r-nested', name: 'Login', type: 'request', request: {} }],
            },
            { id: 'r-top', name: 'Ping', type: 'request', request: {} },
          ],
        } as unknown as Collection,
      ],
    } as never);
  });

  it('renders nothing when no collection has blanked secrets', () => {
    useSyncStore.setState({ blankedSecrets: { 'col-1': [] } });
    const { container } = render(<BlankedSecretsNotice />);
    expect(container.innerHTML).toBe('');
  });

  it('links nested requests, falls back for unknown items, collections and empty fields', () => {
    useSyncStore.setState({
      blankedSecrets: {
        'col-1': [
          { itemId: 'r-nested', kind: 'item', label: 'Login', fields: ['auth.bearer.token'] },
          { itemId: 'gone', kind: 'item', label: 'Gone', fields: [] },
          { itemId: 'col-1', kind: 'collection', label: 'Collection auth', fields: ['auth'] },
        ],
        'col-unknown': [{ itemId: 'x', kind: 'item', label: 'Orphan', fields: ['f'] }],
      } as never,
    });
    render(<BlankedSecretsNotice />);
    const notices = screen.getAllByRole('status');
    expect(notices).toHaveLength(2);
    expect(notices[0]).toHaveTextContent('Re-enter secrets in Team');
    expect(notices[0]).toHaveTextContent('Gone: secret fields');
    expect(notices[1]).toHaveTextContent('Re-enter secrets in a synced collection');
    // Only a request that exists gets a link.
    expect(screen.queryByRole('button', { name: 'Open Gone' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Collection auth' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Login' }));
    expect(h.opened).toEqual(['r-nested']);
  });
});

describe('DisconnectedBindingsCleanup', () => {
  const orphan = (collectionId: string) => ({
    collectionId,
    endpoint: 'https://s3.example.test',
    region: 'us-east-1',
    bucket: 'bkt',
    prefix: 'team',
    addressing: 'path' as const,
    accessKeyId: 'AKID',
    encrypt: false,
  });

  beforeEach(() => {
    for (const fn of [h.find, h.remove, h.toast.success, h.toast.error]) fn.mockReset();
  });

  const look = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Remove disconnected sync bindings…' }));

  it('says when nothing is disconnected', async () => {
    h.find.mockResolvedValueOnce([]);
    render(<DisconnectedBindingsCleanup />);
    look();
    expect(await screen.findByText('No disconnected sync bindings.')).toBeTruthy();
  });

  it('reports a failed read, with a generic message for non-errors', async () => {
    h.find.mockRejectedValueOnce(new Error('ipc down')).mockRejectedValueOnce('x');
    render(<DisconnectedBindingsCleanup />);
    look();
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('ipc down'));
    look();
    await waitFor(() =>
      expect(h.toast.error).toHaveBeenLastCalledWith('Could not read the bindings.')
    );
  });

  it('lists orphans, keeps them on "Keep", and removes them after confirming', async () => {
    h.find.mockResolvedValue([orphan('a'), orphan('b')]);
    h.remove.mockResolvedValueOnce(['a', 'b']);
    render(<DisconnectedBindingsCleanup />);
    look();
    expect(await screen.findByText('bkt/team (a)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep bindings' }));
    expect(h.remove).not.toHaveBeenCalled();
    look();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove 2 bindings' }));
    await waitFor(() =>
      expect(h.toast.success).toHaveBeenCalledWith(
        'Removed 2 disconnected bindings. The bucket was not changed.'
      )
    );
    expect(h.remove).toHaveBeenCalledWith(['a', 'b']);
    expect(screen.getByRole('button', { name: 'Remove disconnected sync bindings…' })).toBeTruthy();
  });

  it('reports a failed removal and keeps the list', async () => {
    h.find.mockResolvedValue([orphan('a')]);
    h.remove.mockRejectedValueOnce('nope').mockRejectedValueOnce(new Error('locked'));
    render(<DisconnectedBindingsCleanup />);
    look();
    const remove = await screen.findByRole('button', { name: 'Remove 1 binding' });
    fireEvent.click(remove);
    await waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith('Could not remove the bindings.')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1 binding' }));
    await waitFor(() => expect(h.toast.error).toHaveBeenLastCalledWith('locked'));
  });
});
