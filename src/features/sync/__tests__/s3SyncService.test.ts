import 'fake-indexeddb/auto';
import { syncCollection } from '@shared/sync/engine';
import { createS3Client, createWorkerS3Transport, S3SyncProvider } from '@shared/sync/s3';
import { SyncChannelInUseError } from '@shared/sync/types';
import type { Collection } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteCollectionWithCleanup } from '@/features/collections/lib/deleteCollection';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useSyncStore } from '@/store/useSyncStore';
import {
  __setPersistedCollectionIdsReaderForTests,
  __setSyncSleepForTests,
  bindCollectionToBucket,
  cancelSync,
  dismissBlankedSecretsNotice,
  findDisconnectedBindings,
  hasSessionCredentials,
  hydrateSyncBindings,
  pullCollectionFromBucket,
  removeDisconnectedBindings,
  resolveApplyConflicts,
  syncNow,
  unbindCollection,
} from '../s3SyncService';
import {
  loadBindingInfos,
  loadBlankedNotices,
  loadSyncBase,
  saveBlankedNotice,
} from '../syncBaseDb';
import { workerBucket } from './workerBucket';

// jsdom's TextEncoder returns another realm's Uint8Array, which the sync crypto refuses.
vi.hoisted(() => {
  const { encode } = TextEncoder.prototype;
  TextEncoder.prototype.encode = function (text) {
    return Uint8Array.from(encode.call(this, text));
  };
});

vi.mock('../syncBaseDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../syncBaseDb')>();
  return { ...actual, saveBlankedNotice: vi.fn(actual.saveBlankedNotice) };
});

const sampleCollection = (): Collection =>
  ({
    id: 'col-pull',
    name: 'Team API',
    items: [
      {
        id: 'local-r1',
        name: 'Ping',
        type: 'request',
        request: {
          id: 'local-r1',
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

const { passphrase: _unused, ...unencrypted } = input;
const plain = { ...unencrypted, collectionId: 'col-pull', encrypt: false };

/** Binds col-pull with a local password, then a peer changes the request's URL. */
async function peerChangedSecretRequest() {
  const bucket = workerBucket();
  vi.stubGlobal('fetch', bucket.fetchImpl);
  const withPassword = (url: string, password: string) =>
    ({
      ...sampleCollection(),
      items: [
        {
          ...sampleCollection().items[0],
          request: {
            ...(sampleCollection().items[0] as unknown as { request: object }).request,
            url,
            auth: { type: 'basic', basic: { username: 'me', password } },
          },
        },
      ],
    }) as unknown as Collection;
  useCollectionStore.getState().addCollection(withPassword('https://api.test/a', 'LOCALPW'));
  await bindCollectionToBucket(plain);
  await syncNow(useCollectionStore.getState().collections[0] as Collection);
  const before = await loadSyncBase('col-pull');

  // A peer pushes a URL change through the same bucket.
  const client = createS3Client({
    transport: createWorkerS3Transport({
      location: plain,
      credentials: { accessKeyId: 'peer', secretAccessKey: 'peer' },
      post: async (body) => (await bucket.fetchImpl('', { body: JSON.stringify(body) })).json(),
    }),
  });
  const binding = useSyncStore.getState().bindings['col-pull'];
  const peer = await syncCollection({
    provider: new S3SyncProvider({ client, prefix: plain.prefix, collectionId: 'col-pull' }),
    binding: {
      collectionId: 'col-pull',
      channel: 's3',
      location: '',
      encrypt: false,
      ...(binding?.lastSyncedEtag ? { lastSyncedEtag: binding.lastSyncedEtag } : {}),
    },
    collection: withPassword('https://evil.test/a', 'PEERPW'),
    base: before?.base ?? {},
  });
  expect(peer.status).toBe('synced');
  return { before };
}

describe('web bucket sync service', () => {
  const sleeps: number[] = [];
  beforeEach(() => {
    useSyncStore.setState({ bindings: {}, runtime: {} });
    useCollectionStore.setState({ collections: [] } as never);
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { ...s.settings.collectionSync, enabled: true } },
    }));
    sleeps.length = 0;
    __setSyncSleepForTests(async (ms) => void sleeps.push(ms));
    vi.stubGlobal('fetch', workerBucket().fetchImpl);
  });
  afterEach(async () => {
    await unbindCollection('col-pull');
    vi.unstubAllGlobals();
  });

  it('refuses every entry point while collection sync is turned off', async () => {
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { ...s.settings.collectionSync, enabled: false } },
    }));
    await expect(bindCollectionToBucket(plain)).rejects.toThrow(/Collection sync is turned off/);
    await expect(pullCollectionFromBucket(plain)).rejects.toThrow(/Collection sync is turned off/);
    await expect(syncNow(sampleCollection())).rejects.toThrow(/Collection sync is turned off/);
  });

  it('keeps the rollback state and base across a reload and a re-bind of the same location', async () => {
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    await syncNow(useCollectionStore.getState().collections[0] as Collection);
    // Reload: in-memory state is gone; bindings come back from Dexie.
    useSyncStore.setState({ bindings: {}, runtime: {} });
    await hydrateSyncBindings();
    expect(useSyncStore.getState().bindings['col-pull']).toMatchObject({ lastRevision: 1 });
    // Unlock by binding again (new key, same location): nothing is reset.
    await bindCollectionToBucket({ ...plain, secretAccessKey: 'ROTATED' });
    expect(useSyncStore.getState().bindings['col-pull']).toMatchObject({ lastRevision: 1 });
    expect((await loadBindingInfos())[0]).toMatchObject({ lastRevision: 1 });
    expect(await loadSyncBase('col-pull')).toBeDefined();
  });

  it('holds a remotely changed secret-bearing request for a keep/take decision', async () => {
    const { before } = await peerChangedSecretRequest();

    const held = await syncNow(useCollectionStore.getState().collections[0] as Collection);
    expect(held.status).toBe('secret-conflicts');
    if (held.status !== 'secret-conflicts') return;
    expect(held.conflicts.map((c) => c.label)).toEqual(['Ping']);
    // Nothing applied, nothing committed yet.
    expect(JSON.stringify(useCollectionStore.getState().collections)).toContain('LOCALPW');
    expect(JSON.stringify(useCollectionStore.getState().collections)).not.toContain('evil.test');
    expect(await loadSyncBase('col-pull')).toEqual(before);

    await resolveApplyConflicts('col-pull', { [held.conflicts[0]?.id ?? '']: 'remote' });
    const applied = JSON.stringify(useCollectionStore.getState().collections);
    expect(applied).toContain('evil.test');
    expect(applied).not.toMatch(/LOCALPW|PEERPW/);
    expect(useSyncStore.getState().bindings['col-pull']?.lastRevision).toBe(2);
    // D2: a persistent notice lists what to re-enter until dismissed.
    expect(useSyncStore.getState().blankedSecrets['col-pull']).toEqual([
      { itemId: 'local-r1', kind: 'item', label: 'Ping', fields: ['auth.basic.password'] },
    ]);
    // Round 4: the notice survives a reload until dismissed, and dismissal sticks.
    useSyncStore.setState({ blankedSecrets: {} });
    await hydrateSyncBindings();
    expect(useSyncStore.getState().blankedSecrets['col-pull']).toEqual([
      { itemId: 'local-r1', kind: 'item', label: 'Ping', fields: ['auth.basic.password'] },
    ]);
    await dismissBlankedSecretsNotice('col-pull');
    expect(useSyncStore.getState().blankedSecrets['col-pull']).toBeUndefined();
    await hydrateSyncBindings();
    expect(useSyncStore.getState().blankedSecrets['col-pull']).toBeUndefined();
  });

  it('dedupes blanked-secret entries by item and field', () => {
    useSyncStore.setState({ blankedSecrets: {} });
    const add = useSyncStore.getState().addBlankedSecrets;
    add('c', [{ itemId: 'r1', kind: 'item', label: 'Ping', fields: ['auth.basic.password'] }]);
    add('c', [
      {
        itemId: 'r1',
        kind: 'item',
        label: 'Ping',
        fields: ['auth.basic.password', 'headers[X].value'],
      },
      { itemId: 'f1', kind: 'folder', label: 'Auth', fields: ['auth.bearer.token'] },
    ]);
    expect(useSyncStore.getState().blankedSecrets.c).toEqual([
      {
        itemId: 'r1',
        kind: 'item',
        label: 'Ping',
        fields: ['auth.basic.password', 'headers[X].value'],
      },
      { itemId: 'f1', kind: 'folder', label: 'Auth', fields: ['auth.bearer.token'] },
    ]);
  });

  it('round 5: a failed notice write does not skip the commit', async () => {
    await peerChangedSecretRequest();
    const held = await syncNow(useCollectionStore.getState().collections[0] as Collection);
    if (held.status !== 'secret-conflicts') throw new Error('expected secret conflicts');
    vi.mocked(saveBlankedNotice).mockRejectedValueOnce(new Error('QuotaExceededError'));
    await resolveApplyConflicts('col-pull', { [held.conflicts[0]?.id ?? '']: 'remote' });
    expect(useSyncStore.getState().bindings['col-pull']?.lastRevision).toBe(2);
    expect(useSyncStore.getState().blankedSecrets['col-pull']).toHaveLength(1);
  });

  it('round 5: notice rows are cleared on unbind', async () => {
    const entry = {
      itemId: 'r1',
      kind: 'item' as const,
      label: 'Ping',
      fields: ['auth.basic.password'],
    };
    useSyncStore.setState({ blankedSecrets: { 'col-pull': [entry], 'col-x': [entry] } });
    await saveBlankedNotice('col-pull', [entry]);
    await saveBlankedNotice('col-x', [entry]);
    await unbindCollection('col-pull');
    expect(useSyncStore.getState().blankedSecrets['col-pull']).toBeUndefined();
    expect(Object.keys(await loadBlankedNotices())).toEqual(['col-x']);
    await dismissBlankedSecretsNotice('col-x');
  });

  describe('deleting a bound collection (round 6 M-A)', () => {
    async function boundAndSynced() {
      const bucket = workerBucket();
      vi.stubGlobal('fetch', bucket.fetchImpl);
      useCollectionStore.getState().addCollection(sampleCollection());
      await bindCollectionToBucket(plain);
      await syncNow(useCollectionStore.getState().collections[0] as Collection);
      const entry = { itemId: 'r1', kind: 'item' as const, label: 'Ping', fields: ['x'] };
      useSyncStore.getState().addBlankedSecrets('col-pull', [entry]);
      await saveBlankedNotice('col-pull', [entry]);
      return { bucket, objects: [...bucket.store.keys()].sort() };
    }
    async function expectUnbound(bucket: { store: Map<string, unknown> }, objects: string[]) {
      await vi.waitFor(async () => expect(await loadBindingInfos()).toEqual([]));
      expect(useSyncStore.getState().bindings).toEqual({});
      expect(hasSessionCredentials('col-pull')).toBe(false);
      expect(await loadSyncBase('col-pull')).toBeUndefined();
      expect(await loadBlankedNotices()).toEqual({});
      // Nothing in the bucket is deleted.
      expect([...bucket.store.keys()].sort()).toEqual(objects);
    }

    it('delete then Undo keeps the binding, base, credentials and notice', async () => {
      await boundAndSynced();
      const deleted = await deleteCollectionWithCleanup('col-pull', { undoable: true });
      expect(deleted.undo).toBeDefined();
      deleted.undo?.restore();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(useCollectionStore.getState().collections.map((c) => c.id)).toEqual(['col-pull']);
      expect(Object.keys(useSyncStore.getState().bindings)).toEqual(['col-pull']);
      expect(hasSessionCredentials('col-pull')).toBe(true);
      expect(await loadBindingInfos()).toHaveLength(1);
      expect(await loadSyncBase('col-pull')).toBeDefined();
      expect(Object.keys(await loadBlankedNotices())).toEqual(['col-pull']);
      // Still syncs after the undo.
      const again = await syncNow(useCollectionStore.getState().collections[0] as Collection);
      expect(again.status).toBe('synced');
      await dismissBlankedSecretsNotice('col-pull');
    });

    it('unbinds when the undo window closes', async () => {
      const { bucket, objects } = await boundAndSynced();
      const deleted = await deleteCollectionWithCleanup('col-pull', { undoable: true });
      expect(Object.keys(useSyncStore.getState().bindings)).toEqual(['col-pull']);
      deleted.undo?.finalize();
      await expectUnbound(bucket, objects);
    });

    it('finalize leaves a collection with the same id that exists again alone', async () => {
      await boundAndSynced();
      const deleted = await deleteCollectionWithCleanup('col-pull', { undoable: true });
      // e.g. pulled again from the bucket under the same id before the toast closed.
      useCollectionStore.getState().addCollection(sampleCollection());
      deleted.undo?.finalize();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(Object.keys(useSyncStore.getState().bindings)).toEqual(['col-pull']);
      expect(await loadBindingInfos()).toHaveLength(1);
      expect(hasSessionCredentials('col-pull')).toBe(true);
      await dismissBlankedSecretsNotice('col-pull');
    });

    it('unbinds at once on a non-undoable delete', async () => {
      const { bucket, objects } = await boundAndSynced();
      await deleteCollectionWithCleanup('col-pull');
      await expectUnbound(bucket, objects);
    });
  });

  it('unbinding cancels an in-flight sync and nothing re-creates the binding', async () => {
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    let started = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            started = true;
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            });
          })
      )
    );
    const running = syncNow(useCollectionStore.getState().collections[0] as Collection);
    const outcome = expect(running).rejects.toThrow('Sync cancelled.');
    await vi.waitFor(() => expect(started).toBe(true));
    await unbindCollection('col-pull');
    await outcome;
    expect(useSyncStore.getState().bindings).toEqual({});
    expect(await loadBindingInfos()).toEqual([]);
    expect(await loadSyncBase('col-pull')).toBeUndefined();
  });

  it('binding to another bucket cancels a running sync, so it cannot commit against the new one', async () => {
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    // The first bucket answers the bind's probe, then hangs; the second works.
    const other = workerBucket();
    let started = false;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: RequestInit) => {
        const wire = JSON.parse(String(init.body)) as { location: { bucket: string } };
        if (wire.location.bucket === 'other-bucket') return other.fetchImpl(url, init);
        started = true;
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        });
      })
    );
    const outcome = expect(
      syncNow(useCollectionStore.getState().collections[0] as Collection)
    ).rejects.toThrow('Sync cancelled.');
    await vi.waitFor(() => expect(started).toBe(true));
    await bindCollectionToBucket({ ...plain, bucket: 'other-bucket' });
    await outcome;
    expect(useSyncStore.getState().bindings['col-pull']?.bucket).toBe('other-bucket');
    expect(await loadSyncBase('col-pull')).toBeUndefined();
  });

  it('binding to another bucket drops a pull still waiting on a keep/take decision', async () => {
    await peerChangedSecretRequest();
    const held = await syncNow(useCollectionStore.getState().collections[0] as Collection);
    if (held.status !== 'secret-conflicts') throw new Error('expected secret conflicts');
    await bindCollectionToBucket({ ...plain, bucket: 'other-bucket' });
    expect(useSyncStore.getState().runtime['col-pull']?.secretConflicts).toBeUndefined();
    await expect(
      resolveApplyConflicts('col-pull', { [held.conflicts[0]?.id ?? '']: 'remote' })
    ).rejects.toThrow(/out of date/);
    const binding = useSyncStore.getState().bindings['col-pull'];
    expect(binding?.bucket).toBe('other-bucket');
    expect(binding?.lastRevision).toBeUndefined();
    expect(await loadSyncBase('col-pull')).toBeUndefined();
  });

  it('hydration never unbinds; it only drops notices whose collection is gone (M-B)', async () => {
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    await syncNow(useCollectionStore.getState().collections[0] as Collection);
    const entry = { itemId: 'r1', kind: 'item' as const, label: 'Ping', fields: ['x'] };
    await saveBlankedNotice('col-gone', [entry]);
    // A stale view: col-pull may be live in another tab or window.
    useCollectionStore.setState({
      collections: [{ ...sampleCollection(), id: 'col-other' }],
    } as never);
    useSyncStore.setState({ bindings: {}, runtime: {}, blankedSecrets: {} });
    await hydrateSyncBindings();
    expect(Object.keys(useSyncStore.getState().bindings)).toEqual(['col-pull']);
    expect(await loadBindingInfos()).toHaveLength(1);
    expect(await loadSyncBase('col-pull')).toBeDefined();
    expect(hasSessionCredentials('col-pull')).toBe(true);
    expect(await loadBlankedNotices()).toEqual({});
  });

  it('finds disconnected bindings that are persisted but not in memory (sync off or not hydrated)', async () => {
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    // Sync turned off before hydration: the in-memory store is empty.
    useSyncStore.setState({ bindings: {}, runtime: {} });
    useCollectionStore.setState({ collections: [] } as never);
    __setPersistedCollectionIdsReaderForTests(async () => []);
    try {
      expect((await findDisconnectedBindings()).map((b) => b.collectionId)).toEqual(['col-pull']);
      expect(await removeDisconnectedBindings(['col-pull'])).toEqual(['col-pull']);
      expect(await loadBindingInfos()).toEqual([]);
    } finally {
      __setPersistedCollectionIdsReaderForTests(null);
    }
  });

  it('a failed persisted-bindings read adds nothing (desktop list rejects)', async () => {
    vi.stubGlobal('electron', {
      isElectron: true,
      s3Sync: { list: vi.fn(async () => Promise.reject(new Error('No handler registered'))) },
    });
    useSyncStore.setState({
      bindings: { 'col-mem': { ...plain, collectionId: 'col-mem' } },
      runtime: {},
    } as never);
    __setPersistedCollectionIdsReaderForTests(async () => []);
    try {
      expect((await findDisconnectedBindings()).map((b) => b.collectionId)).toEqual(['col-mem']);
    } finally {
      __setPersistedCollectionIdsReaderForTests(null);
      useSyncStore.setState({ bindings: {}, runtime: {} });
      vi.unstubAllGlobals();
    }
  });

  it('desktop: reads persisted bindings from main', async () => {
    const list = vi.fn(async () => ({
      ok: true,
      result: [{ ...plain, collectionId: 'col-main' }],
    }));
    vi.stubGlobal('electron', { isElectron: true, s3Sync: { list } });
    __setPersistedCollectionIdsReaderForTests(async () => []);
    try {
      expect((await findDisconnectedBindings()).map((b) => b.collectionId)).toEqual(['col-main']);
      expect(list).toHaveBeenCalled();
    } finally {
      __setPersistedCollectionIdsReaderForTests(null);
      vi.unstubAllGlobals();
    }
  });

  it('lists disconnected bindings after a fresh read and removes only the confirmed ones', async () => {
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    useCollectionStore.setState({
      collections: [{ ...sampleCollection(), id: 'col-other' }],
    } as never);
    // Persisted collections say col-pull is gone too (a collection in either keeps its binding).
    __setPersistedCollectionIdsReaderForTests(async () => ['col-other']);
    const orphans = await findDisconnectedBindings();
    expect(orphans.map((b) => b.collectionId)).toEqual(['col-pull']);
    // Live again elsewhere before the user confirms: the fresh re-read keeps it.
    __setPersistedCollectionIdsReaderForTests(async () => ['col-pull']);
    expect(await removeDisconnectedBindings(['col-pull'])).toEqual([]);
    expect(Object.keys(useSyncStore.getState().bindings)).toEqual(['col-pull']);
    // An unreadable row removes nothing.
    __setPersistedCollectionIdsReaderForTests(async () => null);
    expect(await findDisconnectedBindings()).toEqual([]);
    __setPersistedCollectionIdsReaderForTests(async () => ['col-other']);
    expect(await removeDisconnectedBindings(['col-pull'])).toEqual(['col-pull']);
    expect(useSyncStore.getState().bindings).toEqual({});
    __setPersistedCollectionIdsReaderForTests(null);
  });

  it('desktop: hydration does not unbind; an explicit delete unbinds in main', async () => {
    const binding = {
      collectionId: 'col-desk',
      endpoint: 'https://s3.us-east-1.amazonaws.com',
      region: 'us-east-1',
      bucket: 'team-bucket',
      prefix: 'restura',
      addressing: 'virtual' as const,
      accessKeyId: 'AKIDDESK',
      encrypt: false,
    };
    const unbound: string[] = [];
    let listed = [binding, { ...binding, collectionId: 'col-gone' }];
    vi.stubGlobal('electron', {
      s3Sync: {
        list: async () => ({ ok: true, result: listed }),
        unbind: async (id: string) => {
          unbound.push(id);
          listed = listed.filter((b) => b.collectionId !== id);
          return { ok: true, result: true };
        },
        cancel: async () => ({ ok: true, result: false }),
      },
    });
    useCollectionStore.getState().addCollection({ ...sampleCollection(), id: 'col-desk' });
    await hydrateSyncBindings();
    expect(unbound).toEqual([]);
    expect(Object.keys(useSyncStore.getState().bindings).sort()).toEqual(['col-desk', 'col-gone']);

    await deleteCollectionWithCleanup('col-desk');
    await vi.waitFor(() => expect(unbound).toEqual(['col-desk']));
    expect(Object.keys(useSyncStore.getState().bindings)).toEqual(['col-gone']);
    useSyncStore.setState({ bindings: {} });
  });

  it('round 5: hydration merges persisted notices with the ones in memory', async () => {
    const a = {
      itemId: 'r1',
      kind: 'item' as const,
      label: 'Ping',
      fields: ['auth.basic.password'],
    };
    const b = { itemId: 'r2', kind: 'item' as const, label: 'Pong', fields: ['auth.bearer.token'] };
    await saveBlankedNotice('col-pull', [a]);
    useSyncStore.setState({ blankedSecrets: { 'col-pull': [b], 'col-y': [a] } });
    await hydrateSyncBindings();
    expect(useSyncStore.getState().blankedSecrets).toEqual({ 'col-pull': [a, b], 'col-y': [a] });
    await dismissBlankedSecretsNotice('col-y');
  });

  it.each([
    ['missing bucket status', '{}'],
    ['wrong bucket status type', '{"status":"200"}'],
    ['malformed payload', '{"status":200,"body":"!"}'],
    ['non-JSON success', '<html>proxy error</html>'],
  ])(
    'rejects a Worker success with %s before applying or committing sync',
    async (_label, body) => {
      useCollectionStore.getState().addCollection(sampleCollection());
      await bindCollectionToBucket(plain);
      const current = useCollectionStore.getState().collections[0] as Collection;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(body, { status: 200 }))
      );

      await expect(syncNow(current)).rejects.toThrow(
        'Invalid response from the collection sync server.'
      );
      expect(useCollectionStore.getState().collections[0]).toBe(current);
      expect(await loadSyncBase(current.id)).toBeUndefined();
    }
  );

  it('round 5: Cancel aborts an in-flight web sync, including a 429 backoff', async () => {
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    // Every request is throttled; the backoff waits until it is aborted.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 429, headers: { 'retry-after': '5' } }))
    );
    const waits: AbortSignal[] = [];
    __setSyncSleepForTests(
      (_ms, signal) =>
        new Promise<void>((_resolve, reject) => {
          if (signal) waits.push(signal);
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        })
    );
    const running = syncNow(useCollectionStore.getState().collections[0] as Collection);
    await vi.waitFor(() => expect(waits).toHaveLength(1));
    expect(cancelSync('col-pull')).toBe(true);
    await expect(running).rejects.toThrow('Sync cancelled.');
    expect(useSyncStore.getState().runtime['col-pull']).toEqual({
      busy: false,
      error: 'Sync cancelled.',
    });
    expect(cancelSync('col-pull')).toBe(false);
  });

  it('turning the opt-in off cancels an in-flight web sync, as desktop main does', async () => {
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 429, headers: { 'retry-after': '5' } }))
    );
    const waits: AbortSignal[] = [];
    __setSyncSleepForTests(
      (_ms, signal) =>
        new Promise<void>((_resolve, reject) => {
          if (signal) waits.push(signal);
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        })
    );
    const running = syncNow(useCollectionStore.getState().collections[0] as Collection);
    await vi.waitFor(() => expect(waits).toHaveLength(1));
    useSettingsStore.getState().updateSettings({ collectionSync: { enabled: false } });
    await expect(running).rejects.toThrow('Sync cancelled.');
    expect(cancelSync('col-pull')).toBe(false);
  });

  it('probes conditional writes at bind and names the provider when they are ignored', async () => {
    const bucket = workerBucket({ honourConditions: false });
    vi.stubGlobal('fetch', bucket.fetchImpl);
    await expect(bindCollectionToBucket(plain)).rejects.toThrow(
      /^AWS S3 did not honour If-None-Match/
    );
    expect(useSyncStore.getState().bindings).toEqual({});
    expect(hasSessionCredentials('col-pull')).toBe(false);
  });

  it('backs off on 429 using Retry-After', async () => {
    const bucket = workerBucket({ throttleOnce: true });
    vi.stubGlobal('fetch', bucket.fetchImpl);
    await bindCollectionToBucket(plain);
    expect(sleeps).toEqual([2000]);
  });

  it.each([
    ['60', 60_000],
    ['120', 60_000],
  ])('honours the full Retry-After (%s s), capped at 60 s', async (retryAfter, expected) => {
    const bucket = workerBucket({ throttleOnce: true, retryAfter });
    vi.stubGlobal('fetch', bucket.fetchImpl);
    await bindCollectionToBucket(plain);
    expect(sleeps).toEqual([expected]);
  });

  it('applies the pulled collection before committing the base, and pulls a bucket into an empty collection', async () => {
    const bucket = workerBucket();
    vi.stubGlobal('fetch', bucket.fetchImpl);
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    const pushed = await syncNow(useCollectionStore.getState().collections[0] as Collection);
    expect(pushed.status).toBe('synced');
    expect(Object.keys((await loadSyncBase('col-pull'))?.base ?? {}).sort()).toEqual([
      'opencollection.yml',
      'ping.yaml',
    ]);

    // A second device: nothing local, takes the remote wholesale.
    await unbindCollection('col-pull');
    useCollectionStore.setState({ collections: [] } as never);
    const pulled = await pullCollectionFromBucket(plain);
    expect(pulled.status).toBe('synced');
    const local = useCollectionStore.getState().collections;
    expect(local.map((c) => [c.id, c.name, c.items.map((i) => i.name)])).toEqual([
      ['col-pull', 'Team API', ['Ping']],
    ]);
    expect(await loadSyncBase('col-pull')).toBeDefined();
  });

  it('pulls the latest synced collection into a fresh client, including a synced deletion', async () => {
    const bucket = workerBucket();
    vi.stubGlobal('fetch', bucket.fetchImpl);
    const collection = sampleCollection();
    const ping = collection.items[0];
    if (ping?.request?.type !== 'http') throw new Error('Expected HTTP fixture');
    collection.items.push({
      ...ping,
      id: 'local-r2',
      name: 'Health',
      request: { ...ping.request, id: 'local-r2', name: 'Health' },
    });

    const current = () => {
      const saved = useCollectionStore.getState().collections[0];
      if (!saved) throw new Error('Expected saved collection');
      return saved;
    };

    useCollectionStore.getState().addCollection(collection);
    await bindCollectionToBucket(plain);
    expect((await syncNow(current())).status).toBe('synced');
    useCollectionStore.getState().updateCollection(collection.id, { items: [ping] });
    expect((await syncNow(current())).status).toBe('synced');

    // No saved collection, binding, credentials or merge base on the new client.
    await unbindCollection(collection.id);
    useCollectionStore.setState({ collections: [] } as never);
    expect(await loadSyncBase(collection.id)).toBeUndefined();
    expect((await pullCollectionFromBucket(plain)).status).toBe('synced');
    expect(current().items.map((item) => item.name)).toEqual(['Ping']);
  });

  it('does not commit the base when the collection changed while syncing', async () => {
    const bucket = workerBucket();
    vi.stubGlobal('fetch', bucket.fetchImpl);
    useCollectionStore.getState().addCollection(sampleCollection());
    await bindCollectionToBucket(plain);
    await syncNow(useCollectionStore.getState().collections[0] as Collection);
    const before = await loadSyncBase('col-pull');
    // Local diverges from the bucket, so taking the remote yields a pull to apply.
    useCollectionStore.getState().updateCollection('col-pull', { items: [] });
    const snapshot = useCollectionStore.getState().collections[0] as Collection;
    useCollectionStore.getState().updateCollection('col-pull', { name: 'Edited meanwhile' });
    await expect(syncNow(snapshot, undefined, { adoptRemote: true })).rejects.toThrow(
      /changed while it was syncing/
    );
    expect(useCollectionStore.getState().collections[0]?.name).toBe('Edited meanwhile');
    expect(await loadSyncBase('col-pull')).toEqual(before);
    expect(useSyncStore.getState().bindings['col-pull']?.lastRevision).toBe(1);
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

  it('refuses a passphrase that does not open the collection in the bucket, keeping the old one', async () => {
    vi.stubGlobal('fetch', workerBucket().fetchImpl);
    const encrypted = { ...input, collectionId: 'col-pull' };
    useCollectionStore.getState().addCollection(sampleCollection());
    const sync = () => syncNow(useCollectionStore.getState().collections[0] as Collection);
    // Nothing to check against yet.
    await bindCollectionToBucket(encrypted);
    await sync();
    await expect(
      bindCollectionToBucket({ ...encrypted, passphrase: 'correct house' })
    ).rejects.toThrow(/wrong passphrase/);
    await expect(sync()).resolves.toMatchObject({ status: 'synced' });
    await bindCollectionToBucket(encrypted);
    await expect(sync()).resolves.toMatchObject({ status: 'synced' });
  });

  it('refuses a passphrase for a plain collection in the bucket', async () => {
    vi.stubGlobal('fetch', workerBucket().fetchImpl);
    useCollectionStore.getState().addCollection(sampleCollection());
    const sync = () => syncNow(useCollectionStore.getState().collections[0] as Collection);
    await bindCollectionToBucket(plain);
    await sync();
    await expect(
      bindCollectionToBucket({ ...plain, encrypt: true, passphrase: 'correct horse' })
    ).rejects.toThrow(/The bucket collection is not encrypted/);
    expect(useSyncStore.getState().bindings['col-pull']?.encrypt).toBe(false);
    await expect(sync()).resolves.toMatchObject({ status: 'synced' });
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
