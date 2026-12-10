import 'fake-indexeddb/auto';
import type { S3SyncBindingInfo } from '@shared/sync/s3/ipc-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSyncStore } from '@/store/useSyncStore';
import { hasBucketBinding, readPersistedBindingIds } from '../persistedBindings';
import { deleteBindingInfo, saveBindingInfo } from '../syncBaseDb';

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

afterEach(async () => {
  delete (window as { electron?: unknown }).electron;
  useSyncStore.setState({ bindings: {} });
  await deleteBindingInfo('c-web');
});

describe('persisted bucket bindings (authoritative read)', () => {
  it('web: reads the sync Dexie bindings table even when the sync store is empty', async () => {
    await saveBindingInfo(info('c-web'));
    expect(useSyncStore.getState().bindings['c-web']).toBeUndefined();
    expect(await readPersistedBindingIds()).toEqual(new Set(['c-web']));
    expect(await hasBucketBinding('c-web')).toBe(true);
    expect(await hasBucketBinding('other')).toBe(false);
  });

  it('desktop: asks main, not the in-memory store', async () => {
    const list = vi.fn(async () => ({ ok: true as const, result: [info('c-desk')] }));
    (window as unknown as { electron: unknown }).electron = { s3Sync: { list } };
    expect(await hasBucketBinding('c-desk')).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('desktop: a failed list is an error, never "not bound"', async () => {
    (window as unknown as { electron: unknown }).electron = {
      s3Sync: { list: async () => ({ ok: false as const, error: 'boom' }) },
    };
    await expect(hasBucketBinding('c-desk')).rejects.toThrow('boom');
  });
});
