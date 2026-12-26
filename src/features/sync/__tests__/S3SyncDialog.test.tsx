import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import type { Collection } from '@shared/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSyncStore } from '@/store/useSyncStore';
import { S3SyncDialog } from '../S3SyncDialog';

const h = vi.hoisted(() => ({
  hasCreds: true,
  bind: vi.fn(async (_input: unknown) => undefined),
  pull: vi.fn(async (_input: unknown) => undefined),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('../s3SyncService', () => ({
  bindCollectionToBucket: h.bind,
  cancelSync: vi.fn(),
  findDisconnectedBindings: vi.fn(async () => []),
  hasSessionCredentials: () => h.hasCreds,
  pullCollectionFromBucket: h.pull,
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
  h.pull.mockClear();
  h.toast.success.mockClear();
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

  it('asks only for credentials after a web reload, and requires the passphrase only when encrypted', () => {
    h.hasCreds = false;
    const view = open();
    expect(screen.getByLabelText(/only if the collection in the bucket is encrypted/)).toBeTruthy();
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

  it('takes the passphrase of a bucket collection that turned out to be encrypted', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Update credentials' }));
    type('Secret access key', 'S');
    type(/Passphrase/, 'short');
    expect(save().disabled).toBe(true);
    type(/Passphrase/, 'correct horse');
    fireEvent.click(save());
    await waitFor(() =>
      expect(h.bind).toHaveBeenCalledWith(
        expect.objectContaining({ encrypt: true, passphrase: 'correct horse' })
      )
    );
  });

  it('sends the session token and passphrase of an encrypted binding', async () => {
    useSyncStore.setState({ bindings: { 'col-team-1': { ...binding, encrypt: true } } });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Update credentials' }));
    type('Secret access key', 'S');
    type('Session token (optional)', 'TOKEN');
    type(/Passphrase/, 'correct horse');
    fireEvent.click(save());
    await waitFor(() =>
      expect(h.bind).toHaveBeenCalledWith(
        expect.objectContaining({
          encrypt: true,
          sessionToken: 'TOKEN',
          passphrase: 'correct horse',
        })
      )
    );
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

describe('S3SyncDialog bind and pull forms', () => {
  const submit = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const fillLocation = () => {
    type('Bucket', 'bkt');
    type('Access key ID', ' AK ');
    type('Secret access key', 'SK');
  };
  beforeEach(() => useSyncStore.setState({ bindings: {}, runtime: {} }));

  it('binds a collection, encrypted by default, only once both passphrases match', async () => {
    open();
    fillLocation();
    expect(submit('Connect bucket').disabled).toBe(true);
    type('Passphrase (8+ characters)', 'correct horse');
    type('Confirm passphrase', 'something else');
    expect(submit('Connect bucket').disabled).toBe(true);
    type('Confirm passphrase', 'correct horse');
    type('Session token (optional)', 'TOKEN');
    fireEvent.click(submit('Connect bucket'));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith(expect.stringMatching(/bkt/)));
    expect(h.bind).toHaveBeenCalledWith({
      collectionId: 'col-team-1',
      endpoint: 'https://s3.us-east-1.amazonaws.com',
      region: 'us-east-1',
      bucket: 'bkt',
      prefix: 'restura',
      addressing: 'virtual',
      accessKeyId: 'AK',
      secretAccessKey: 'SK',
      sessionToken: 'TOKEN',
      encrypt: true,
      passphrase: 'correct horse',
    });
    // Secrets do not stay in the form.
    expect((screen.getByLabelText('Secret access key') as HTMLInputElement).value).toBe('');
  });

  it('keeps the preset endpoint in step with the region, and leaves a typed one alone', () => {
    open();
    const endpoint = () => (screen.getByLabelText('Endpoint') as HTMLInputElement).value;
    type('Region', 'eu-west-1');
    expect(endpoint()).toBe('https://s3.eu-west-1.amazonaws.com');
    type('Endpoint', 'https://s3.dualstack.eu-west-1.amazonaws.com');
    type('Region', 'eu-west-2');
    expect(endpoint()).toBe('https://s3.dualstack.eu-west-1.amazonaws.com');
  });

  it('says what is wrong with the passphrase', () => {
    open();
    expect(screen.queryByRole('alert')).toBeNull();
    type('Passphrase (8+ characters)', 'short');
    expect(screen.getByRole('alert').textContent).toBe('Use at least 8 characters.');
    type('Passphrase (8+ characters)', 'correct horse');
    expect(screen.queryByRole('alert')).toBeNull();
    type('Confirm passphrase', 'correct hoarse');
    expect(screen.getByRole('alert').textContent).toBe('The passphrases do not match.');
    type('Confirm passphrase', 'correct horse');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('follows the chosen provider and sends no passphrase when encryption is off', async () => {
    open();
    fireEvent.click(screen.getByRole('radio', { name: /R2/ }));
    expect((screen.getByLabelText('Region') as HTMLInputElement).value).toBe('auto');
    type('Endpoint', 'https://acct.r2.cloudflarestorage.com');
    fillLocation();
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.queryByLabelText('Confirm passphrase')).toBeNull();
    fireEvent.click(submit('Connect bucket'));
    await waitFor(() => expect(h.bind).toHaveBeenCalled());
    const sent = h.bind.mock.calls[0]?.[0];
    expect(sent).toMatchObject({ addressing: 'path', region: 'auto', encrypt: false });
    expect(sent).not.toHaveProperty('passphrase');
  });

  it('pulls by collection id and closes; a failed pull stays open with its reason', async () => {
    const onOpenChange = vi.fn();
    render(<S3SyncDialog open onOpenChange={onOpenChange} />);
    fillLocation();
    fireEvent.click(screen.getByRole('switch'));
    expect(submit('Pull collection').disabled).toBe(true);
    type(/^Collection id/, ' col-remote ');
    h.pull.mockRejectedValueOnce(new Error('Nothing to pull'));
    fireEvent.click(submit('Pull collection'));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Nothing to pull'));
    expect(onOpenChange).not.toHaveBeenCalled();
    await waitFor(() => expect(submit('Pull collection').disabled).toBe(false));
    fireEvent.click(submit('Pull collection'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(h.pull).toHaveBeenLastCalledWith(
      expect.objectContaining({ collectionId: 'col-remote' })
    );
    expect(h.bind).not.toHaveBeenCalled();
  });
});
