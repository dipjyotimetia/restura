import 'fake-indexeddb/auto';
import { SyncChannelInUseError } from '@shared/sync/types';
import { beforeEach, describe, expect, it } from 'vitest';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';
import { bindCollectionToBucket, hasSessionCredentials, unbindCollection } from '../s3SyncService';
import { loadBindingInfos } from '../syncBaseDb';

const input = {
  collectionId: 'col-web',
  endpoint: 'https://s3.us-east-1.amazonaws.com',
  region: 'us-east-1',
  bucket: 'team-bucket',
  prefix: 'restura',
  addressing: 'virtual' as const,
  accessKeyId: 'AKIDWEB',
  secretAccessKey: 'WEBSECRETKEY',
  encrypt: true,
  passphrase: 'correct horse',
};

describe('web bucket sync service', () => {
  beforeEach(() => {
    useSyncStore.setState({ bindings: {}, runtime: {} });
  });

  it('keeps credentials in session memory only, never in the store or Dexie', async () => {
    await bindCollectionToBucket(input);
    expect(hasSessionCredentials('col-web')).toBe(true);
    const visible = JSON.stringify([useSyncStore.getState(), await loadBindingInfos()]);
    expect(visible).toContain('AKIDWEB');
    expect(visible).not.toMatch(/WEBSECRETKEY|correct horse/);
    await unbindCollection('col-web');
    expect(hasSessionCredentials('col-web')).toBe(false);
    expect(await loadBindingInfos()).toEqual([]);
  });

  it('refuses a folder/git-backed collection', async () => {
    useFileCollectionStore.setState({
      fileCollections: { 'col-file': { directoryPath: '/x' } as never },
    } as never);
    await expect(
      bindCollectionToBucket({ ...input, collectionId: 'col-file' })
    ).rejects.toBeInstanceOf(SyncChannelInUseError);
  });

  it('rejects an invalid bucket name before storing anything', async () => {
    await expect(bindCollectionToBucket({ ...input, bucket: 'Bad_Bucket' })).rejects.toThrow(
      /bucket name/
    );
    expect(useSyncStore.getState().bindings).toEqual({});
  });
});
