// The real persisted-collections read behind "Remove disconnected sync
// bindings…", against the genuine Dexie adapter on fake-indexeddb (the global
// noop dexie-storage mock is lifted for this file).
import 'fake-indexeddb/auto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/lib/shared/dexie-storage');

import { db } from '@/lib/shared/database';
import { readPersistedCollectionIds, useCollectionStore } from '@/store/useCollectionStore';

const NAME = 'collection-storage';

async function putRaw(encryptedData: string) {
  await db.collections.put({
    id: NAME,
    name: NAME,
    updatedAt: Date.now(),
    encryptedData,
  } as never);
}

describe('readPersistedCollectionIds (real Dexie adapter)', () => {
  beforeEach(async () => {
    await db.collections.clear();
  });
  afterAll(async () => {
    await db.delete();
  });

  it('reads the ids from the {state:{collections}, version} row', async () => {
    const storage = useCollectionStore.persist.getOptions().storage;
    await storage?.setItem(NAME, {
      state: { collections: [{ id: 'col-a' }, { id: 'col-b' }] } as never,
      version: 5,
    });
    expect(await readPersistedCollectionIds()).toEqual(['col-a', 'col-b']);
  });

  it('returns null for a missing row, a corrupt row and a row of the wrong shape', async () => {
    expect(await readPersistedCollectionIds()).toBeNull();
    await putRaw('{not json');
    expect(await readPersistedCollectionIds()).toBeNull();
    // A read-only check: the corrupt row is left for the store's own recovery.
    expect((await db.collections.get(NAME))?.encryptedData).toBe('{not json');
    await putRaw(JSON.stringify({ state: { other: 1 }, version: 5 }));
    expect(await readPersistedCollectionIds()).toBeNull();
    // An invalid ID must not authorize disconnected-binding cleanup.
    await putRaw(JSON.stringify({ state: { collections: [{ id: 123 }] }, version: 5 }));
    expect(await readPersistedCollectionIds()).toBeNull();
  });
});
