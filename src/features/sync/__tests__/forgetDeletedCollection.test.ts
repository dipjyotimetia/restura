import 'fake-indexeddb/auto';
import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';
import { forgetDeletedCollectionSync } from '../forgetDeletedCollection';
import { deleteBindingInfo, loadBindingInfos, saveBindingInfo } from '../syncBaseDb';

function info(collectionId: string): S3SyncBindingInfo {
  return {
    collectionId,
    endpoint: 'https://s3.example.com',
    region: 'us-east-1',
    bucket: 'b',
    prefix: 'p',
    addressing: 'path',
    accessKeyId: 'AKIA',
    encrypt: false,
  } as S3SyncBindingInfo;
}

beforeEach(() => {
  // Sync off / not hydrated: the in-memory store knows no binding.
  useSyncStore.setState({ bindings: {} });
  useCollectionStore.setState({ collections: [] });
});

afterEach(async () => {
  delete (window as { electron?: unknown }).electron;
  await deleteBindingInfo('gone');
});

describe('forgetDeletedCollectionSync with sync off (binding only persisted)', () => {
  it('web: removes the binding from the sync Dexie bindings table', async () => {
    await saveBindingInfo(info('gone'));
    await forgetDeletedCollectionSync('gone');
    expect((await loadBindingInfos()).map((b) => b.collectionId)).not.toContain('gone');
  });

  it('desktop: asks main for the bindings and unbinds the deleted one', async () => {
    const unbind = vi.fn(async () => ({ ok: true as const, result: true as const }));
    const list = vi.fn(async () => ({ ok: true as const, result: [info('gone')] }));
    const cancel = vi.fn(async () => ({ ok: true as const, result: false }));
    (window as unknown as { electron: unknown }).electron = { s3Sync: { list, unbind, cancel } };
    await forgetDeletedCollectionSync('gone');
    expect(list).toHaveBeenCalled();
    expect(unbind).toHaveBeenCalledWith('gone');
  });

  it('desktop: no persisted binding means nothing is unbound', async () => {
    const unbind = vi.fn(async () => ({ ok: true as const, result: true as const }));
    const list = vi.fn(async () => ({ ok: true as const, result: [info('other')] }));
    (window as unknown as { electron: unknown }).electron = { s3Sync: { list, unbind } };
    await forgetDeletedCollectionSync('gone');
    expect(unbind).not.toHaveBeenCalled();
  });

  it('keeps the binding when a collection with that id is live again', async () => {
    const unbind = vi.fn(async () => ({ ok: true as const, result: true as const }));
    const list = vi.fn(async () => ({ ok: true as const, result: [info('gone')] }));
    (window as unknown as { electron: unknown }).electron = { s3Sync: { list, unbind } };
    const store = useCollectionStore.getState();
    store.addCollection({ ...store.createNewCollection('Back'), id: 'gone' });
    await forgetDeletedCollectionSync('gone');
    expect(unbind).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });
});
