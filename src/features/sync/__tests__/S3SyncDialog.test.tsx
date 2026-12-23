import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import type { Collection } from '@shared/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSyncStore } from '@/store/useSyncStore';
import { S3SyncDialog } from '../S3SyncDialog';

const h = vi.hoisted(() => ({
  hasCreds: true,
  bind: vi.fn(async (_input: unknown) => undefined),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('../s3SyncService', () => ({
  bindCollectionToBucket: h.bind,
  cancelSync: vi.fn(),
  findDisconnectedBindings: vi.fn(async () => []),
  hasSessionCredentials: () => h.hasCreds,
  pullCollectionFromBucket: vi.fn(),
  removeDisconnectedBindings: vi.fn(),
  resolveApplyConflicts: vi.fn(),
  syncNow: vi.fn(),
  unbindCollection: vi.fn(),
}));

const collection = { id: 'col-team-1', name: 'Team', items: [] } as unknown as Collection;
const location = {
  collectionId: 'col-team-1',
  endpoint: 'https://minio.example.test',
  region: 'eu-west-1',
  bucket: 'bkt',
  prefix: 'team',
  addressing: 'path' as const,
  encrypt: false,
};
const binding: S3SyncBindingInfo = { ...location, accessKeyId: 'OLDKEY', lastRevision: 3 };

const open = () => render(<S3SyncDialog collection={collection} open onOpenChange={vi.fn()} />);
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Save credentials' }) as HTMLButtonElement;

beforeEach(() => {
  h.hasCreds = true;
  h.bind.mockClear();
  h.toast.error.mockClear();
  useSyncStore.setState({ bindings: { 'col-team-1': binding }, runtime: {} });
});

describe('S3SyncDialog for a bound collection', () => {
  it('shows the collection id the pull form asks for, and copies it', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    open();
    expect(screen.getByText('col-team-1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy id' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('col-team-1'));
    vi.unstubAllGlobals();
  });

  it('replaces the credentials without disconnecting or asking for the location again', async () => {
    open();
    expect(screen.queryByLabelText('Secret access key')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Update credentials' }));
    expect(screen.queryByLabelText('Bucket')).toBeNull();
    expect((screen.getByLabelText('Access key ID') as HTMLInputElement).value).toBe('OLDKEY');
    type('Access key ID', 'NEWKEY');
    type('Secret access key', 'NEWSECRET');
    fireEvent.click(save());
    await waitFor(() =>
      expect(h.bind).toHaveBeenCalledWith({
        ...location,
        accessKeyId: 'NEWKEY',
        secretAccessKey: 'NEWSECRET',
      })
    );
    await waitFor(() => expect(screen.queryByLabelText('Secret access key')).toBeNull());
  });

  it('asks only for credentials after a web reload, and the passphrase only when encrypted', () => {
    h.hasCreds = false;
    const view = open();
    expect(screen.queryByLabelText(/Passphrase/)).toBeNull();
    type('Secret access key', 'S');
    expect(save().disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    view.unmount();

    useSyncStore.setState({ bindings: { 'col-team-1': { ...binding, encrypt: true } } });
    open();
    type('Secret access key', 'S');
    expect(save().disabled).toBe(true);
    type(/Passphrase/, 'correct horse');
    expect(save().disabled).toBe(false);
  });

  it('keeps the form open when the bucket refuses the new credentials', async () => {
    h.bind.mockRejectedValueOnce(new Error('Access denied'));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Update credentials' }));
    type('Secret access key', 'WRONG');
    fireEvent.click(save());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Access denied'));
    expect(save()).toBeTruthy();
  });
});
