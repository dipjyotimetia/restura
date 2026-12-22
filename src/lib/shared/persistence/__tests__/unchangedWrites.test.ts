import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../database';
import { __resetDexieStorageStateForTests, createDexieStorage } from '../../dexie-storage';
import { __resetKeyProviderForTests } from '../../keyProvider';

vi.unmock('@/lib/shared/dexie-storage');

const NAME = 'websocket-storage';
const value = (url: string) => ({ state: { url }, version: 1 });
const open = () => createDexieStorage<{ url: string }>({ tableName: 'websocketConnections' });

async function stored() {
  const row = (await db.websocketConnections.get(NAME)) as { encryptedData: string } | undefined;
  return row ? JSON.parse(row.encryptedData) : undefined;
}

describe('unchanged persist writes', () => {
  beforeEach(async () => {
    await db.clearAllData();
    __resetDexieStorageStateForTests();
    __resetKeyProviderForTests();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes a value once, however often the same value is saved', async () => {
    const put = vi.spyOn(db.websocketConnections, 'put');
    const storage = open();
    for (let i = 0; i < 5; i++) await storage.setItem(NAME, value('ws://a'));
    expect(put).toHaveBeenCalledTimes(1);

    await storage.setItem(NAME, value('ws://b'));
    await storage.setItem(NAME, value('ws://a'));
    expect(put).toHaveBeenCalledTimes(3);
    expect(await stored()).toEqual(value('ws://a'));
  });

  it('writes again when the row was removed or replaced in between', async () => {
    const storage = open();
    await storage.setItem(NAME, value('ws://a'));
    await storage.removeItem(NAME);
    await storage.setItem(NAME, value('ws://a'));
    expect(await stored()).toEqual(value('ws://a'));

    await db.websocketConnections.put({
      id: NAME,
      name: NAME,
      updatedAt: 1,
      encryptedData: JSON.stringify(value('ws://imported')),
    } as never);
    await storage.setItem(NAME, value('ws://a'));
    expect(await stored()).toEqual(value('ws://a'));
  });

  it('retries a value whose write failed, and writes when the row cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = open();
    const put = vi.spyOn(db.websocketConnections, 'put');
    put.mockRejectedValueOnce(new Error('disk'));
    await storage.setItem(NAME, value('ws://a'));
    expect(await stored()).toBeUndefined();
    await storage.setItem(NAME, value('ws://a'));
    expect(await stored()).toEqual(value('ws://a'));

    put.mockClear();
    vi.spyOn(db.websocketConnections, 'get').mockRejectedValueOnce(new Error('read'));
    await storage.setItem(NAME, value('ws://a'));
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('always writes rows too large to be worth comparing', async () => {
    const put = vi.spyOn(db.websocketConnections, 'put');
    const storage = open();
    const big = value('x'.repeat(300 * 1024));
    await storage.setItem(NAME, big);
    await storage.setItem(NAME, big);
    expect(put).toHaveBeenCalledTimes(2);
  });
});
