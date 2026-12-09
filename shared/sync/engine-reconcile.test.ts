import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '../types';
import { type SyncSuccess, syncCollection } from './engine';
import { layoutFilesToCollection } from './engine-layout';
import { reconcilePulledCollection } from './engine-reconcile';
import { prepareCollectionForSync } from './prepare-collection';
import {
  type CollectionSyncProvider,
  type RemoteRef,
  SyncConflictError,
  type SyncManifest,
} from './types';

class Mem implements CollectionSyncProvider {
  readonly channel = 's3' as const;
  objects = new Map<string, Uint8Array>();
  manifest: RemoteRef | null = null;
  n = 0;
  async getManifest() {
    return this.manifest ? structuredClone(this.manifest) : null;
  }
  async getObject(path: string) {
    return this.objects.get(path) as Uint8Array;
  }
  async putObject(path: string, bytes: Uint8Array) {
    this.objects.set(path, bytes);
  }
  async deleteObject() {}
  async putManifest(m: SyncManifest, { ifMatch }: { ifMatch: string | null }) {
    if ((this.manifest?.etag ?? null) !== ifMatch) throw new SyncConflictError(ifMatch, null);
    this.manifest = { value: structuredClone(m), etag: `"${++this.n}"` };
    return this.manifest.etag;
  }
}

/** What a peer's push looks like once this machine pulls it: redacted, re-parsed. */
function pull(remote: Collection): Collection {
  return layoutFilesToCollection(prepareCollectionForSync(remote).files, remote.id);
}

type Req = Record<string, unknown>;
function http(id: string, name: string, over: Req = {}): CollectionItem {
  return {
    id,
    name,
    type: 'request',
    request: {
      id,
      name,
      type: 'http',
      method: 'GET',
      url: 'https://api.test/x',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
      ...over,
    },
  } as unknown as CollectionItem;
}
const basic = (username: string, password: string) => ({
  auth: { type: 'basic', basic: { username, password } },
});
function coll(items: CollectionItem[], extra: Record<string, unknown> = {}): Collection {
  return { id: 'col-1', name: 'Team', items, ...extra } as unknown as Collection;
}
const reqOf = (item: CollectionItem | undefined) =>
  (item as unknown as { request: Req & { auth?: { basic?: { password?: string } } } }).request;
const json = (value: unknown) => JSON.stringify(value);

describe('reconcilePulledCollection: fail-closed secret handling', () => {
  it('keeps an untouched secret-bearing item verbatim and applies a peer edit to a secret-free one', () => {
    const local = coll([
      http('r-login', 'Login', basic('alice', 'ALICEPW')),
      http('r-list', 'List'),
    ]);
    const remote = coll([
      http('x1', 'Login', basic('alice', 'ALICEPW')),
      http('x2', 'List', { url: 'https://api.test/list-v2' }),
    ]);
    const result = reconcilePulledCollection(local, pull(remote));
    expect(result.conflicts).toEqual([]);
    expect(result.collection.items[0]).toEqual(local.items[0]);
    expect(result.collection.items[1]?.id).toBe('r-list');
    expect(reqOf(result.collection.items[1]).url).toBe('https://api.test/list-v2');
  });

  it('raises a conflict instead of grafting when the username and URL change (bob at evil.test)', () => {
    const local = coll([http('r1', 'Login', basic('alice', 'ALICEPW'))]);
    const remote = coll([
      http('r1', 'Login', { ...basic('bob', 'ALICEPW'), url: 'https://evil.test/collect' }),
    ]);
    const result = reconcilePulledCollection(local, pull(remote));
    expect(result.conflicts.map((c) => [c.kind, c.label])).toEqual([['item', 'Login']]);
    // Unresolved: the local item stands in; nothing remote carries the secret.
    expect(result.collection.items[0]).toEqual(local.items[0]);
    const taken = reconcilePulledCollection(local, pull(remote), {
      [result.conflicts[0]?.id ?? '']: 'remote',
    });
    expect(taken.conflicts).toEqual([]);
    expect(reqOf(taken.collection.items[0]).url).toBe('https://evil.test/collect');
    expect(json(taken.collection)).not.toContain('ALICEPW');
  });

  it('never moves secrets between same-named siblings or across a name swap', () => {
    const local = coll([
      http('a', 'Login', { ...basic('a', 'PW-A'), url: 'https://a.test' }),
      http('b', 'Login', { ...basic('b', 'PW-B'), url: 'https://b.test' }),
      http('c', 'Alpha', basic('c', 'PW-C')),
      http('d', 'Beta', basic('d', 'PW-D')),
    ]);
    const remote = coll([
      http('b', 'Login', { ...basic('b', 'PW-B'), url: 'https://b2.test' }),
      http('a', 'Login', { ...basic('a', 'PW-A'), url: 'https://a2.test' }),
      http('c', 'Beta', basic('c', 'PW-C')),
      http('d', 'Alpha', basic('d', 'PW-D')),
    ]);
    const result = reconcilePulledCollection(local, pull(remote));
    // Unresolved conflicts leave every local item exactly as it was (remote order).
    const byId = (items: CollectionItem[]) => [...items].sort((x, y) => x.id.localeCompare(y.id));
    expect(byId(result.collection.items)).toEqual(byId(local.items));
    expect(result.conflicts).toHaveLength(4);
    const allRemote = Object.fromEntries(result.conflicts.map((c) => [c.id, 'remote' as const]));
    expect(json(reconcilePulledCollection(local, pull(remote), allRemote).collection)).not.toMatch(
      /PW-/
    );
  });

  it('does not re-pair duplicate secret header keys', () => {
    const headers = (a: string, b: string) => ({
      headers: [
        { id: 'h1', key: 'Authorization', value: a, enabled: true },
        { id: 'h2', key: 'Authorization', value: b, enabled: false },
      ],
    });
    const local = coll([http('r1', 'Call', headers('Bearer ONE', 'Bearer TWO'))]);
    const remote = coll([
      http('r1', 'Call', {
        headers: [
          { id: 'h2', key: 'Authorization', value: 'Bearer TWO', enabled: true },
          { id: 'h1', key: 'Authorization', value: 'Bearer ONE', enabled: false },
          { id: 'h3', key: 'X-Trace', value: 'peer', enabled: true },
        ],
      }),
    ]);
    const result = reconcilePulledCollection(local, pull(remote));
    expect(result.conflicts).toHaveLength(1);
    expect(result.collection.items[0]).toEqual(local.items[0]);
  });

  it('applies a remotely cleared non-secret value instead of restoring it from local', () => {
    const local = coll([http('r1', 'Trace', { url: 'https://api.test/t' })], {
      variables: [{ id: 'v1', key: 'host', value: 'api.test', enabled: true }],
    });
    const remote = coll([http('r1', 'Trace', { url: '' })], {
      variables: [{ id: 'v1', key: 'host', value: '', enabled: true }],
    });
    const result = reconcilePulledCollection(local, pull(remote));
    expect(result.conflicts).toEqual([]);
    expect(reqOf(result.collection.items[0]).url).toBe('');
    expect(result.collection.variables?.map((v) => [v.key, v.value])).toEqual([['host', '']]);
  });

  it('covers URL userinfo/query secrets, form passwords and path variables', () => {
    const secretRequest = (method: string) =>
      http('r1', 'Slots', {
        method,
        url: 'https://user:URLPW@api.test/items/:id?api_key=QSECRET',
        pathVariables: [{ id: 'p1', key: 'id', value: 'PATHVAL', enabled: true }],
        body: {
          type: 'x-www-form-urlencoded',
          formUrlEncoded: [{ id: 'f1', key: 'password', value: 'FORMPW', enabled: true }],
        },
      });
    const local = coll([secretRequest('GET')]);
    const same = reconcilePulledCollection(local, pull(coll([secretRequest('GET')])));
    expect(same.conflicts).toEqual([]);
    expect(same.collection.items[0]).toEqual(local.items[0]);

    const changed = reconcilePulledCollection(local, pull(coll([secretRequest('POST')])));
    expect(changed.conflicts).toHaveLength(1);
    expect(changed.collection.items[0]).toEqual(local.items[0]);
    const taken = reconcilePulledCollection(local, pull(coll([secretRequest('POST')])), {
      [changed.conflicts[0]?.id ?? '']: 'remote',
    });
    expect(json(taken.collection)).not.toMatch(/URLPW|QSECRET|FORMPW/);
  });

  it('handles folder auth and collection auth with the same rule; private variables stay', () => {
    const folder = (url: string, token: string) =>
      ({
        id: 'f1',
        name: 'Users',
        type: 'folder',
        auth: { type: 'bearer', bearer: { token } },
        items: [http('r1', 'Get', { url })],
      }) as unknown as CollectionItem;
    const root = {
      auth: { type: 'bearer', bearer: { token: 'ROOT-TOKEN' } },
      variables: [
        { id: 'v1', key: 'host', value: 'api.test', enabled: true },
        { id: 'v2', key: 'mine', value: 'PRIVATE-VAL', enabled: true, private: true },
      ],
    };
    const local = coll([folder('https://api.test/1', 'FOLDER-TOKEN')], root);
    const remote = coll([folder('https://api.test/2', 'FOLDER-TOKEN')], root);
    const result = reconcilePulledCollection(local, pull(remote));
    expect(result.conflicts).toEqual([]);
    const f = result.collection.items[0] as unknown as Record<string, unknown> & {
      items: CollectionItem[];
    };
    expect(f.id).toBe('f1');
    expect(json(f.auth)).toContain('FOLDER-TOKEN');
    expect(reqOf(f.items[0]).url).toBe('https://api.test/2');
    expect(json(result.collection.auth)).toContain('ROOT-TOKEN');
    expect(result.collection.variables?.map((v) => v.value)).toEqual(['api.test', 'PRIVATE-VAL']);

    const rootChanged = reconcilePulledCollection(
      local,
      pull(coll(remote.items, { ...root, name: 'Renamed' }))
    );
    expect(rootChanged.conflicts.map((c) => c.kind)).toEqual(['collection']);
  });

  it('works end to end on a real pull through syncCollection', async () => {
    const provider = new Mem();
    const binding = { collectionId: 'col-1', channel: 's3' as const, location: '', encrypt: false };
    const v = (url: string) => coll([http('r1', 'Login', { ...basic('me', 'PASSWORD'), url })]);
    const a = await syncCollection({
      provider,
      binding,
      collection: v('https://a.test'),
      base: {},
    });
    if (a.status !== 'synced') throw new Error('a');
    await syncCollection({
      provider,
      binding: { ...binding, lastSyncedEtag: a.etag },
      collection: v('https://peer.test'),
      base: a.newBase,
    });
    const pulled = (await syncCollection({
      provider,
      binding: { ...binding, lastSyncedEtag: a.etag },
      collection: v('https://a.test'),
      base: a.newBase,
    })) as SyncSuccess;
    const result = reconcilePulledCollection(
      v('https://a.test'),
      pulled.pulledCollection as Collection
    );
    expect(result.conflicts.map((c) => c.label)).toEqual(['Login']);
    expect(reqOf(result.collection.items[0]).auth?.basic?.password).toBe('PASSWORD');
    expect(reqOf(result.collection.items[0]).url).toBe('https://a.test');
  });
});
