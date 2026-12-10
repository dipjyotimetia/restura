import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { isDbClosed } from '@/lib/shared/persistence/storageEvents';
import { loadBlankedNotices } from '../syncBaseDb';

describe('sync Dexie database', () => {
  it('closes and asks for a reload when another tab upgrades the schema', async () => {
    await loadBlankedNotices();
    expect(isDbClosed()).toBe(false);
    // A newer tab opens a higher version; this tab must not block it.
    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('restura-sync-bases', 1000);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('blocked by the old tab'));
    });
    upgraded.close();
    expect(isDbClosed()).toBe(true);
  });
});
