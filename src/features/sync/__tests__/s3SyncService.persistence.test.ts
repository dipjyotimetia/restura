// Bucket sync against the genuine Dexie adapter on fake-indexeddb (the global
// noop dexie-storage mock is lifted): the merge base may only advance past what
// this device really saved, or the next sync pushes the old version back.
import 'fake-indexeddb/auto';
import type { Collection } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/lib/shared/dexie-storage');

import { db } from '@/lib/shared/database';
import { whenPersistWritesSettled } from '@/lib/shared/persistence/pendingWrites';
import { isCollectionSaved, useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useSyncStore } from '@/store/useSyncStore';
import {
  bindCollectionToBucket,
  pullCollectionFromBucket,
  syncNow,
  unbindCollection,
} from '../s3SyncService';
import { loadSyncBase } from '../syncBaseDb';
import { workerBucket } from './workerBucket';

const ID = 'col-saved';
const ROW = 'collection-storage';
const input = {
  collectionId: ID,
  endpoint: 'https://s3.us-east-1.amazonaws.com',
  region: 'us-east-1',
  bucket: 'team-bucket',
  prefix: 'restura',
  addressing: 'virtual' as const,
  accessKeyId: 'AKID',
  secretAccessKey: 'SECRET',
  encrypt: false,
};

const collection = (description: string) =>
  ({ id: ID, name: 'Team API', description, items: [] }) as unknown as Collection;
const current = () => useCollectionStore.getState().collections[0] as Collection;

/** What another tab's write does: the row changes, this tab's memory does not. */
async function saveFromAnotherTab(description: string) {
  await whenPersistWritesSettled();
  const row = await db.collections.get(ROW);
  const value = JSON.parse((row as unknown as { encryptedData: string }).encryptedData);
  value.state.collections = [collection(description)];
  await db.collections.put({ ...row, encryptedData: JSON.stringify(value) } as never);
}

describe('bucket sync and what is saved on this device', () => {
  let bucket: ReturnType<typeof workerBucket>;
  beforeEach(async () => {
    bucket = workerBucket();
    vi.stubGlobal('fetch', bucket.fetchImpl);
    useSyncStore.setState({ bindings: {}, runtime: {} });
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { ...s.settings.collectionSync, enabled: true } },
    }));
    useCollectionStore.setState({ collections: [collection('one')] } as never);
    await bindCollectionToBucket(input);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await unbindCollection(ID);
    vi.unstubAllGlobals();
  });

  it('knows whether the collection in memory is the saved one', async () => {
    expect(await isCollectionSaved(ID)).toBe(true);
    // The edit's own write is waited for.
    useCollectionStore.getState().updateCollection(ID, { description: 'two' });
    expect(await isCollectionSaved(ID)).toBe(true);
    await saveFromAnotherTab('theirs');
    expect(await isCollectionSaved(ID)).toBe(false);
  });

  it('refuses to upload a copy another tab has replaced', async () => {
    expect((await syncNow(current())).status).toBe('synced');
    await saveFromAnotherTab('theirs');
    const requests = bucket.fetchImpl.mock.calls.length;
    await expect(syncNow(current())).rejects.toThrow(/another tab or window/);
    expect(bucket.fetchImpl.mock.calls.length).toBe(requests);
    expect(useSyncStore.getState().runtime[ID]?.error).toMatch(/Reload/);
  });

  it('does not record a pull that could not be saved', async () => {
    await syncNow(current());
    // A peer (here: a fresh device) changes the collection.
    const mine = useCollectionStore.getState().collections;
    const binding = useSyncStore.getState().bindings[ID];
    const before = await loadSyncBase(ID);
    useCollectionStore.setState({ collections: [collection('peer')] } as never);
    await syncNow(current());
    useCollectionStore.setState({ collections: mine });
    if (!binding || !before) throw new Error('expected a synced binding');
    useSyncStore.getState().setBinding(binding);
    const { saveSyncBase } = await import('../syncBaseDb');
    await saveSyncBase(ID, before.base);
    await whenPersistWritesSettled();

    // Storage is full from here on.
    const put = vi
      .spyOn(db.collections, 'put')
      .mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    await expect(syncNow(current())).rejects.toThrow(/could not be saved on this device/);
    expect(put).toHaveBeenCalled();
    expect((await loadSyncBase(ID))?.base).toEqual(before.base);
    expect(useSyncStore.getState().bindings[ID]?.lastRevision).toBe(1);
  });

  it('still pulls into an empty collection', async () => {
    await syncNow(current());
    await unbindCollection(ID);
    useCollectionStore.setState({ collections: [] } as never);
    await pullCollectionFromBucket(input);
    expect(current().name).toBe('Team API');
  });
});
