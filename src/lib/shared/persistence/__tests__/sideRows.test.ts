import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../database';
import { __resetDexieStorageStateForTests, createDexieStorage } from '../../dexie-storage';
import { __resetKeyProviderForTests } from '../../keyProvider';
import {
  contentHash,
  listRejectedSideRows,
  resetSideRowsForTests,
  saveRejectedSideRow,
} from '../sideRows';
import { __resetStorageEventsForTests } from '../storageEvents';
import { broadcastWrite, isPeerStale } from '../writeCoordination';

vi.unmock('@/lib/shared/dexie-storage');

const PREFIX = 'workflow-storage__invalid-';
const sideKeys = async () =>
  ((await db.workflows.toCollection().primaryKeys()) as string[]).filter((k) =>
    k.startsWith(PREFIX)
  );
const reject = (id: string) => ({ state: { workflows: [{ id }] }, version: 4 });

describe('rejected-record side rows', () => {
  beforeEach(async () => {
    await db.clearAllData();
    __resetDexieStorageStateForTests();
    __resetStorageEventsForTests();
    __resetKeyProviderForTests();
    resetSideRowsForTests();
  });

  afterEach(() => {
    __resetDexieStorageStateForTests();
    vi.restoreAllMocks();
  });

  it('writes identical rejects once, across re-hydrations and sessions', async () => {
    const put = vi.spyOn(db.workflows, 'put');
    const first = await saveRejectedSideRow('workflows', PREFIX, reject('a'));
    expect(first).toMatch(/^workflow-storage__invalid-[0-9a-f]{16}$/);
    expect(await saveRejectedSideRow('workflows', PREFIX, reject('a'))).toBe(first);
    resetSideRowsForTests(); // a new session: the row on disk is found
    expect(await saveRejectedSideRow('workflows', PREFIX, reject('a'))).toBe(first);
    expect(put).toHaveBeenCalledTimes(1);

    await saveRejectedSideRow('workflows', PREFIX, reject('b'));
    expect(await sideKeys()).toHaveLength(2);
  });

  it('keeps only the newest rows per prefix', async () => {
    for (let i = 0; i < 4; i++) {
      await saveRejectedSideRow('workflows', PREFIX, reject(`r${i}`), 2);
      await new Promise((res) => setTimeout(res, 2)); // distinct updatedAt
    }
    const newest = await saveRejectedSideRow('workflows', PREFIX, reject('r4'), 2);
    const keys = await sideKeys();
    expect(keys).toHaveLength(2);
    expect(keys).toContain(newest);
    // The live row and other stores' side rows are untouched.
    await db.workflows.put({ id: 'workflow-storage', name: 'x', updatedAt: 0 } as never);
    await saveRejectedSideRow('workflows', PREFIX, reject('r5'), 2);
    expect(await db.workflows.get('workflow-storage')).toBeDefined();
  });

  it('saves nothing outside a browser window', async () => {
    vi.stubGlobal('window', undefined);
    try {
      expect(await saveRejectedSideRow('workflows', PREFIX, reject('a'))).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(await sideKeys()).toHaveLength(0);
  });

  it('prunes rows that carry no updatedAt as the oldest', async () => {
    // Rows written by an older build may lack updatedAt.
    await db.workflows.bulkPut([
      { id: `${PREFIX}legacy1`, value: 'x' },
      { id: `${PREFIX}legacy2`, value: 'x' },
    ] as never);
    const newest = await saveRejectedSideRow('workflows', PREFIX, reject('n'), 1);
    expect(await sideKeys()).toEqual([newest]);
  });

  it('is never announced to peer tabs', async () => {
    const heard = vi.fn();
    const peer = new BroadcastChannel('restura-dexie-sync');
    peer.onmessage = (event) => heard(event.data);
    await saveRejectedSideRow('workflows', PREFIX, reject('a'));
    broadcastWrite('workflows', `${PREFIX}legacy`); // an adapter write to a side row
    await new Promise((res) => setTimeout(res, 20));
    peer.close();
    expect(heard).not.toHaveBeenCalled();
  });

  it('a peer announcing a side row (older build) does not latch it stale', async () => {
    await createDexieStorage({ tableName: 'workflows' }).getItem('workflow-storage');
    const peer = new BroadcastChannel('restura-dexie-sync');
    peer.postMessage({ table: 'workflows', name: `${PREFIX}123` });
    peer.postMessage({ table: 'workflows', name: 'other-row' });
    peer.close();
    await vi.waitFor(() => expect(isPeerStale('workflows/other-row')).toBe(true));
    expect(isPeerStale(`workflows/${PREFIX}123`)).toBe(false);
  });

  it('lists side rows across tables for startup diagnostics, ignoring live rows', async () => {
    expect(await listRejectedSideRows()).toEqual([]);
    const wf = await saveRejectedSideRow('workflows', PREFIX, reject('a'));
    const env = await saveRejectedSideRow('environments', 'environment-storage__invalid-', {
      state: { environments: [] },
      version: 1,
    });
    await createDexieStorage({ tableName: 'workflows' }).setItem('workflow-storage', {
      state: { workflows: [] },
      version: 4,
    });
    const rows = await listRejectedSideRows();
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { table: 'workflows', key: wf },
        { table: 'environments', key: env },
      ])
    );
  });

  it('still saves rejects where Web Crypto is unavailable (insecure context)', async () => {
    const subtle = globalThis.crypto.subtle;
    Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
    try {
      const a = await contentHash('{"x":1}');
      expect(a).toMatch(/^[0-9a-f]{16}$/);
      expect(await contentHash('{"x":1}')).toBe(a);
      expect(await contentHash('{"x":2}')).not.toBe(a);
      expect(await saveRejectedSideRow('workflows', PREFIX, reject('insecure'))).toMatch(
        /^workflow-storage__invalid-[0-9a-f]{16}$/
      );
      expect(await sideKeys()).toHaveLength(1);
    } finally {
      Object.defineProperty(globalThis.crypto, 'subtle', { value: subtle, configurable: true });
    }
  });
});
