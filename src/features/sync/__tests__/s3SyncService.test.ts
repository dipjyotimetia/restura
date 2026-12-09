import 'fake-indexeddb/auto';
import { base64UrlEncode } from '@shared/sync/crypto';
import { syncCollection } from '@shared/sync/engine';
import {
  createS3Client,
  createWorkerS3Transport,
  S3SyncProvider,
  type S3SyncWireRequest,
} from '@shared/sync/s3';
import { SyncChannelInUseError } from '@shared/sync/types';
import type { Collection } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useSyncStore } from '@/store/useSyncStore';
import {
  __setSyncSleepForTests,
  bindCollectionToBucket,
  dismissBlankedSecretsNotice,
  hasSessionCredentials,
  hydrateSyncBindings,
  pullCollectionFromBucket,
  resolveApplyConflicts,
  syncNow,
  unbindCollection,
} from '../s3SyncService';
import { loadBindingInfos, loadSyncBase } from '../syncBaseDb';

/** The Worker route in front of an in-memory bucket that honours conditional writes. */
function workerBucket(options: { honourConditions?: boolean; throttleOnce?: boolean } = {}) {
  const store = new Map<string, { body: string; etag: string }>();
  let n = 0;
  let throttled = false;
  const reply = (status: number, json: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(json), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    if (options.throttleOnce && !throttled) {
      throttled = true;
      return reply(429, { error: 'Too many requests' }, { 'retry-after': '2' });
    }
    const wire = JSON.parse(String(init.body)) as S3SyncWireRequest;
    const current = store.get(wire.key);
    if (wire.op === 'get' || wire.op === 'head') {
      if (!current) return reply(200, { status: 404 });
      return reply(200, {
        status: 200,
        etag: current.etag,
        ...(wire.op === 'get' && current.body ? { body: current.body } : {}),
      });
    }
    if (wire.op === 'put') {
      const conflict =
        (wire.ifNoneMatch === '*' && current) ||
        (wire.ifMatch !== undefined && wire.ifMatch !== current?.etag);
      if (conflict && options.honourConditions !== false) return reply(200, { status: 412 });
      const etag = `"${++n}"`;
      store.set(wire.key, { body: wire.body ?? '', etag });
      return reply(200, { status: 200, etag });
    }
    if (wire.op === 'delete') {
      store.delete(wire.key);
      return reply(200, { status: 204 });
    }
    return reply(200, {
      status: 200,
      body: base64UrlEncode(new TextEncoder().encode('<ListBucketResult></ListBucketResult>')),
    });
  });
  return { store, fetchImpl };
}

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
