import type { Collection } from '@shared/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSyncStore } from '@/store/useSyncStore';
import { S3SyncStatus } from '../S3SyncStatus';

const h = vi.hoisted(() => ({
  hasCreds: true,
  syncNow: vi.fn(),
  resolveApplyConflicts: vi.fn(),
  unbindCollection: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
  resolverProps: [] as Array<{ onResolved: (r: unknown) => Promise<void> }>,
}));

vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('../s3SyncService', () => ({
  cancelSync: vi.fn(),
  hasSessionCredentials: () => h.hasCreds,
  resolveApplyConflicts: h.resolveApplyConflicts,
  syncNow: h.syncNow,
  unbindCollection: h.unbindCollection,
}));
vi.mock('../SyncConflictResolver', () => ({
  SyncConflictResolver: (props: { onResolved: (r: unknown) => Promise<void> }) => {
    h.resolverProps.push(props);
    return <div data-testid="file-conflicts" />;
  },
}));

const collection = { id: 'c1', name: 'Team', items: [] } as unknown as Collection;
const binding = {
  collectionId: 'c1',
  endpoint: 'https://s3.example.test',
  region: 'us-east-1',
  bucket: 'bkt',
  prefix: 'team',
  addressing: 'path' as const,
  accessKeyId: 'AKID',
  encrypt: true,
};

beforeEach(() => {
  h.hasCreds = true;
  h.resolverProps.length = 0;
  for (const fn of [
    h.syncNow,
    h.resolveApplyConflicts,
    h.unbindCollection,
    h.toast.success,
    h.toast.warning,
    h.toast.error,
  ]) {
    fn.mockReset();
  }
  useSyncStore.setState({ bindings: { c1: binding }, runtime: {} });
});

const syncButton = () => screen.getByRole('button', { name: 'Sync now' });

describe('S3SyncStatus', () => {
  it('renders nothing for an unbound collection', () => {
    useSyncStore.setState({ bindings: {}, runtime: {} });
    const { container } = render(
      <S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />
    );
    expect(container.innerHTML).toBe('');
  });

  it('shows the location, encryption, never-synced state and missing session credentials', () => {
    h.hasCreds = false;
    render(<S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />);
    expect(screen.getByText(/bkt\/team \(encrypted\)/)).toBeTruthy();
    expect(screen.getByText('Not synced yet')).toBeTruthy();
    expect(screen.getByText('Enter the credentials to sync again.')).toBeTruthy();
  });

  it('shows the last sync time and the last error', () => {
    useSyncStore.setState({
      bindings: { c1: { ...binding, encrypt: false, lastSyncedAt: '2026-01-02T03:04:05.000Z' } },
      runtime: { c1: { busy: false, error: 'Bucket unreachable' } },
    });
    render(<S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />);
    expect(screen.getByText(/^Last synced /)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Bucket unreachable');
  });

  it('announces a sync, mentioning secrets that stayed local', async () => {
    h.syncNow.mockResolvedValueOnce({ status: 'synced', revision: 4, redactedCount: 2 });
    render(<S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />);
    fireEvent.click(syncButton());
    await waitFor(() =>
      expect(h.toast.success).toHaveBeenCalledWith(
        'Synced revision 4. 2 inline secrets stayed local.'
      )
    );
    h.syncNow.mockResolvedValueOnce({ status: 'synced', revision: 5, redactedCount: 0 });
    fireEvent.click(syncButton());
    await waitFor(() => expect(h.toast.success).toHaveBeenLastCalledWith('Synced revision 5.'));
  });

  it('warns about file and secret conflicts', async () => {
    h.syncNow
      .mockResolvedValueOnce({ status: 'conflicts', conflicts: [{}, {}] })
      .mockResolvedValueOnce({ status: 'secret-conflicts', conflicts: [{}] });
    render(<S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />);
    fireEvent.click(syncButton());
    await waitFor(() =>
      expect(h.toast.warning).toHaveBeenCalledWith('2 files changed on both sides. Resolve below.')
    );
    fireEvent.click(syncButton());
    await waitFor(() =>
      expect(h.toast.warning).toHaveBeenLastCalledWith(
        '1 item holding local secrets changed remotely. Choose below.'
      )
    );
  });

  it('reports sync failures, with a generic message for non-errors', async () => {
    h.syncNow.mockRejectedValueOnce(new Error('Denied')).mockRejectedValueOnce('x');
    render(<S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />);
    fireEvent.click(syncButton());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Denied'));
    fireEvent.click(syncButton());
    await waitFor(() => expect(h.toast.error).toHaveBeenLastCalledWith('Sync failed.'));
  });

  it('disconnects, and reports a failed disconnect', async () => {
    h.unbindCollection.mockResolvedValueOnce(undefined).mockRejectedValueOnce('nope');
    render(<S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() =>
      expect(h.toast.success).toHaveBeenCalledWith(expect.stringMatching(/^Disconnected/))
    );
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Could not disconnect.'));
    h.unbindCollection.mockRejectedValueOnce(new Error('main gone'));
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(h.toast.error).toHaveBeenLastCalledWith('main gone'));
  });

  it('applies secret choices and only says "finished" when none remain', async () => {
    useSyncStore.setState({
      bindings: { c1: binding },
      runtime: {
        c1: {
          busy: false,
          secretConflicts: [{ id: '/request:A#0', kind: 'item', label: 'A', blanks: [] }],
        },
      },
    });
    h.resolveApplyConflicts.mockImplementationOnce(async () => {
      useSyncStore.setState({ runtime: { c1: { busy: false } } });
    });
    render(<S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep all local' }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('Sync finished.'));
    expect(h.resolveApplyConflicts).toHaveBeenCalledWith('c1', { '/request:A#0': 'local' });
  });

  it('stays quiet while secret choices remain and reports a failed apply', async () => {
    const secretConflicts = [{ id: '/request:A#0', kind: 'item' as const, label: 'A', blanks: [] }];
    useSyncStore.setState({
      bindings: { c1: binding },
      runtime: { c1: { busy: false, secretConflicts } },
    });
    h.resolveApplyConflicts.mockResolvedValueOnce(undefined).mockRejectedValueOnce('bad');
    render(<S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />);
    const takeAll = () => fireEvent.click(screen.getByRole('button', { name: 'Take all remote' }));
    takeAll();
    await waitFor(() => expect(h.resolveApplyConflicts).toHaveBeenCalledTimes(1));
    expect(h.toast.success).not.toHaveBeenCalled();
    takeAll();
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Sync failed.'));
    h.resolveApplyConflicts.mockRejectedValueOnce(new Error('stale'));
    takeAll();
    await waitFor(() => expect(h.toast.error).toHaveBeenLastCalledWith('stale'));
  });

  it('re-runs the sync with the file resolutions', async () => {
    useSyncStore.setState({
      bindings: { c1: binding },
      runtime: {
        c1: { busy: false, conflicts: [{ path: 'a.yml', remoteSha256: null, localSha256: null }] },
      },
    });
    h.syncNow.mockResolvedValueOnce({ status: 'synced', revision: 9, redactedCount: 0 });
    render(<S3SyncStatus collection={collection} onUpdateCredentials={vi.fn()} />);
    expect(screen.getByTestId('file-conflicts')).toBeTruthy();
    const resolutions = { 'a.yml': { content: 'x', remoteSha256: null, localSha256: null } };
    await h.resolverProps.at(-1)?.onResolved(resolutions);
    expect(h.syncNow).toHaveBeenCalledWith(collection, resolutions);
  });
});
