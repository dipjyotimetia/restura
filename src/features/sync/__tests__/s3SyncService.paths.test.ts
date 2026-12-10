import 'fake-indexeddb/auto';
import type { S3SyncBindingInfo, S3SyncRunResult } from '@shared/sync/s3/ipc-types';
import type { Collection } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useSyncStore } from '@/store/useSyncStore';
import {
  __setSyncSleepForTests,
  bindCollectionToBucket,
  cancelSync,
  forgetDeletedCollection,
  hasSessionCredentials,
  pullCollectionFromBucket,
  resolveApplyConflicts,
  syncNow,
  unbindCollection,
  unlockSessionCredentials,
} from '../s3SyncService';
import { loadBindingInfos } from '../syncBaseDb';

const binding: S3SyncBindingInfo = {
  collectionId: 'col-x',
  endpoint: 'https://s3.us-east-1.amazonaws.com',
  region: 'us-east-1',
  bucket: 'team-bucket',
  prefix: 'restura',
  addressing: 'virtual',
  accessKeyId: 'AKID',
  encrypt: false,
};

const bindInput = { ...binding, secretAccessKey: 'SECRET' };

const collection = (id = 'col-x'): Collection =>
  ({
    id,
    name: 'Team API',
    items: [
      {
        id: 'r1',
        name: 'Ping',
        type: 'request',
        request: {
          id: 'r1',
          name: 'Ping',
          type: 'http',
          method: 'GET',
          url: 'https://api.test/ping',
          headers: [],
          params: [],
          body: { type: 'none' },
          auth: { type: 'none' },
        },
      },
    ],
  }) as unknown as Collection;

const synced = (extra: Partial<Extract<S3SyncRunResult, { status: 'synced' }>> = {}) => ({
  status: 'synced' as const,
  revision: 2,
  lastSyncedAt: '2026-12-01T00:00:00.000Z',
  redactedCount: 0,
  commitToken: 'tok',
  ...extra,
});

function electronSync(overrides: Record<string, unknown> = {}) {
  const api = {
    bind: vi.fn(async (input: S3SyncBindingInfo) => ({
      ok: true as const,
      result: { ...binding, collectionId: input.collectionId },
    })),
    list: vi.fn(async () => ({ ok: true as const, result: [] })),
    sync: vi.fn(async () => ({ ok: true as const, result: synced() as S3SyncRunResult })),
    commit: vi.fn(async () => ({ ok: true as const, result: true as const })),
    unbind: vi.fn(async () => ({ ok: true as const, result: true as const })),
    cancel: vi.fn(async () => ({ ok: true as const, result: true })),
    ...overrides,
  };
  vi.stubGlobal('electron', { isElectron: true, s3Sync: api });
  return api;
}

beforeEach(() => {
  useSyncStore.setState({ bindings: {}, runtime: {} });
  useCollectionStore.setState({ collections: [] } as never);
  useSettingsStore.setState((s) => ({
    settings: {
      ...s.settings,
      allowLocalhost: false,
      allowPrivateIPs: true,
      collectionSync: { ...s.settings.collectionSync, enabled: true },
    },
  }));
  __setSyncSleepForTests(async () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('desktop bucket sync (main owns the secrets)', () => {
  it('binds through main with the Security settings and keeps nothing in Dexie', async () => {
    const api = electronSync();
    const info = await bindCollectionToBucket(bindInput);
    expect(info.collectionId).toBe('col-x');
    expect(api.bind).toHaveBeenCalledWith({
      ...bindInput,
      network: { allowLocalhost: false, allowPrivateIPs: true },
    });
    expect(useSyncStore.getState().bindings['col-x']).toEqual(info);
    expect(await loadBindingInfos()).toEqual([]);
    expect(hasSessionCredentials('col-x')).toBe(true);
  });

  it('surfaces a refused bind as its error message', async () => {
    electronSync({ bind: vi.fn(async () => ({ ok: false, error: 'Access denied by bucket' })) });
    await expect(bindCollectionToBucket(bindInput)).rejects.toThrow('Access denied by bucket');
    expect(useSyncStore.getState().bindings).toEqual({});
  });

  it('runs the sync in main, commits the token and records the new revision', async () => {
    const api = electronSync();
    useSyncStore.getState().setBinding(binding);
    useCollectionStore.getState().addCollection(collection());
    const current = useCollectionStore.getState().collections[0] as Collection;
    const resolutions = { 'a.yml': { content: 'x', remoteSha256: null, localSha256: null } };
    const result = await syncNow(current, resolutions, { adoptRemote: true });
    expect(result.status).toBe('synced');
    expect(api.sync).toHaveBeenCalledWith({
      collectionId: 'col-x',
      collection: current,
      resolutions,
      adoptRemote: true,
      network: { allowLocalhost: false, allowPrivateIPs: true },
    });
    expect(api.commit).toHaveBeenCalledWith({ collectionId: 'col-x', commitToken: 'tok' });
    expect(useSyncStore.getState().bindings['col-x']).toMatchObject({
      lastRevision: 2,
      lastSyncedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(useSyncStore.getState().runtime['col-x']).toMatchObject({ busy: false });
  });

  it('records file conflicts in the runtime without committing', async () => {
    const conflicts = [{ path: 'a.yml', remoteSha256: null, localSha256: null }];
    const api = electronSync({
      sync: vi.fn(async () => ({ ok: true, result: { status: 'conflicts', conflicts } })),
    });
    useSyncStore.getState().setBinding(binding);
    const result = await syncNow(collection());
    expect(result).toEqual({ status: 'conflicts', conflicts });
    expect(api.commit).not.toHaveBeenCalled();
    expect(useSyncStore.getState().runtime['col-x']).toMatchObject({ busy: false, conflicts });
  });

  it('does not commit when the binding was removed while main was syncing', async () => {
    const api = electronSync({
      sync: vi.fn(async () => {
        useSyncStore.getState().removeBinding('col-x');
        return { ok: true, result: synced() };
      }),
    });
    useSyncStore.getState().setBinding(binding);
    await syncNow(collection());
    expect(api.commit).not.toHaveBeenCalled();
    expect(useSyncStore.getState().bindings).toEqual({});
  });

  it('reports a failed main sync in the runtime', async () => {
    electronSync({ sync: vi.fn(async () => ({ ok: false, error: 'Bucket unreachable' })) });
    useSyncStore.getState().setBinding(binding);
    await expect(syncNow(collection())).rejects.toThrow('Bucket unreachable');
    expect(useSyncStore.getState().runtime['col-x']).toMatchObject({
      busy: false,
      error: 'Bucket unreachable',
    });
  });

  it('uses a generic runtime message for a non-Error failure', async () => {
    electronSync({
      sync: vi.fn(async () => {
        throw 'weird';
      }),
    });
    useSyncStore.getState().setBinding(binding);
    await expect(syncNow(collection())).rejects.toBe('weird');
    expect(useSyncStore.getState().runtime['col-x']?.error).toBe('Sync failed.');
  });

  it('Cancel asks main to stop and applies nothing from the late result', async () => {
    let release: (value: unknown) => void = () => undefined;
    const api = electronSync({
      sync: vi.fn(
        () =>
          new Promise((resolve) => {
            release = resolve;
          })
      ),
      cancel: vi.fn(async () => {
        throw new Error('ipc gone');
      }),
    });
    useSyncStore.getState().setBinding(binding);
    const running = syncNow(collection());
    expect(cancelSync('col-x')).toBe(true);
    expect(api.cancel).toHaveBeenCalledWith('col-x');
    expect(cancelSync('col-x')).toBe(false);
    release({ ok: true, result: synced() });
    await expect(running).rejects.toThrow('Sync cancelled.');
    expect(api.commit).not.toHaveBeenCalled();
  });

  it('unbinds in main and keeps Dexie untouched', async () => {
    const api = electronSync();
    useSyncStore.getState().setBinding(binding);
    await unbindCollection('col-x');
    expect(api.unbind).toHaveBeenCalledWith('col-x');
    expect(useSyncStore.getState().bindings).toEqual({});
  });

  it('forgetting a deleted collection swallows an unbind failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    electronSync({ unbind: vi.fn(async () => ({ ok: false, error: 'nope' })) });
    await expect(forgetDeletedCollection('col-x')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('[sync] could not unbind a deleted collection (Error)');
    warn.mockRestore();
  });
});

describe('web bucket sync error paths', () => {
  it('refuses to sync a collection that is not bound', async () => {
    await expect(syncNow(collection())).rejects.toThrow('not bound to a bucket');
  });

  it('needs session credentials after a reload', async () => {
    useSyncStore.getState().setBinding({ ...binding, collectionId: 'col-nocreds' });
    await expect(syncNow(collection('col-nocreds'))).rejects.toThrow(
      'Enter the bucket credentials for this session first.'
    );
    expect(useSyncStore.getState().runtime['col-nocreds']?.error).toMatch(/credentials/);
  });

  it('needs the passphrase for an encrypted binding', async () => {
    useSyncStore.getState().setBinding({ ...binding, collectionId: 'col-enc', encrypt: true });
    unlockSessionCredentials('col-enc', { accessKeyId: 'a', secretAccessKey: 'b' });
    await expect(syncNow(collection('col-enc'))).rejects.toThrow(
      'Enter the sync passphrase first.'
    );
    await unbindCollection('col-enc');
  });

  it('surfaces the Worker route error, or a generic one when it names none', async () => {
    useSyncStore.getState().setBinding({ ...binding, collectionId: 'col-err' });
    unlockSessionCredentials('col-err', { accessKeyId: 'a', secretAccessKey: 'b' });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Collection sync is disabled' }), { status: 403 })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 500 }));
    vi.stubGlobal('fetch', fetchImpl);
    await expect(syncNow(collection('col-err'))).rejects.toThrow('Collection sync is disabled');
    await expect(syncNow(collection('col-err'))).rejects.toThrow('The bucket request failed.');
    await unbindCollection('col-err');
  });

  it('waits until an HTTP-date Retry-After, or backs off exponentially without one', async () => {
    const sleeps: number[] = [];
    __setSyncSleepForTests(async (ms) => void sleeps.push(ms));
    useSyncStore.getState().setBinding({ ...binding, collectionId: 'col-429' });
    unlockSessionCredentials('col-429', { accessKeyId: 'a', secretAccessKey: 'b' });
    const date = new Date(Date.now() + 30_000).toUTCString();
    const throttled = (headers: Record<string, string>) =>
      new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429, headers });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(throttled({ 'retry-after': date }))
      .mockResolvedValueOnce(throttled({}))
      .mockResolvedValueOnce(throttled({ 'retry-after': 'garbage' }))
      .mockResolvedValue(throttled({}));
    vi.stubGlobal('fetch', fetchImpl);
    await expect(syncNow(collection('col-429'))).rejects.toThrow('Too many requests');
    expect(sleeps).toHaveLength(3);
    expect(sleeps[0]).toBeGreaterThan(25_000);
    expect(sleeps[0]).toBeLessThanOrEqual(30_000);
    expect(sleeps.slice(1)).toEqual([1000, 2000]);
    await unbindCollection('col-429');
  });

  it('refuses to finish a keep/take decision with no held result', async () => {
    await expect(resolveApplyConflicts('col-x', {})).rejects.toThrow('out of date');
  });

  it('refuses to pull over an existing collection', async () => {
    useCollectionStore.getState().addCollection(collection());
    await expect(pullCollectionFromBucket(bindInput)).rejects.toThrow('already exists here');
  });

  it('removes the placeholder collection and binding when the bucket is empty', async () => {
    const api = electronSync({ sync: vi.fn(async () => ({ ok: true, result: synced() })) });
    await expect(pullCollectionFromBucket(bindInput)).rejects.toThrow('Nothing to pull');
    expect(useCollectionStore.getState().collections).toEqual([]);
    expect(useSyncStore.getState().bindings).toEqual({});
    expect(api.unbind).toHaveBeenCalledWith('col-x');
  });

  it('refuses to apply a pull once the collection was removed', async () => {
    electronSync({
      sync: vi.fn(async () => {
        useCollectionStore.getState().removeCollection('col-x');
        return { ok: true, result: synced({ pulledCollection: collection() }) };
      }),
    });
    useSyncStore.getState().setBinding(binding);
    useCollectionStore.getState().addCollection(collection());
    await expect(
      syncNow(useCollectionStore.getState().collections[0] as Collection)
    ).rejects.toThrow('removed while it was syncing');
  });
});
