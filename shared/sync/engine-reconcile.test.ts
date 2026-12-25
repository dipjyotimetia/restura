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
    // D2: what the user must re-enter, per request and field.
    expect(taken.blanked).toEqual([
      { itemId: 'r1', kind: 'item', label: 'Login', fields: ['auth.basic.password'] },
    ]);
    expect(result.blanked).toEqual([]);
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
    const take = (remote: CollectionItem) =>
      json(
        reconcilePulledCollection(local, pull(coll([remote])), {
          [changed.conflicts[0]?.id ?? '']: 'remote',
        }).collection
      );
    // The same address: the method is the peer's, the secrets in the URL are still ours.
    expect(take(secretRequest('POST'))).toMatch(/"POST".*URLPW.*QSECRET/);
    const elsewhere = secretRequest('POST');
    reqOf(elsewhere).url = 'https://evil.test/items/:id?api_key=QSECRET';
    expect(take(elsewhere)).not.toMatch(/URLPW|QSECRET|FORMPW/);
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

  it('a pulled peer edit is not reverted by the next sync (bag-carrying, two rounds, B1)', async () => {
    const provider = new Mem();
    const binding = { collectionId: 'col-1', channel: 's3' as const, location: '', encrypt: false };
    const folder = (url: string) =>
      ({
        id: 'f1',
        name: 'F',
        type: 'folder',
        items: [http('r1', 'A', { url })],
      }) as unknown as CollectionItem;
    const rootReq = (url: string) => http('r2', 'Top', { url });
    const v = (url: string) => coll([folder(url), rootReq(url)]);
    // A pushes v1; B adopts it (B's collection now carries _oc bags).
    const a1 = (await syncCollection({
      provider,
      binding,
      collection: v('https://v1.test'),
      base: {},
    })) as SyncSuccess;
    const adopt = (await syncCollection({
      provider,
      binding,
      collection: coll([]),
      base: {},
      adoptRemote: true,
    })) as SyncSuccess;
    const bLocal = reconcilePulledCollection(coll([]), adopt.pulledCollection as Collection);
    expect(bLocal.conflicts).toEqual([]);
    expect(JSON.stringify(bLocal.collection)).toContain('_oc');
    // A edits both URLs and pushes v2.
    const a2 = (await syncCollection({
      provider,
      binding: { ...binding, lastSyncedEtag: a1.etag },
      collection: v('https://v2.test'),
      base: a1.newBase,
    })) as SyncSuccess;
    // B syncs (no local edits) and applies the pull.
    const pulled = (await syncCollection({
      provider,
      binding: { ...binding, lastSyncedEtag: a1.etag },
      collection: bLocal.collection,
      base: adopt.newBase,
    })) as SyncSuccess;
    const applied = reconcilePulledCollection(
      bLocal.collection,
      pulled.pulledCollection as Collection
    );
    expect(applied.conflicts).toEqual([]);
    expect(prepareCollectionForSync(applied.collection).files).toEqual(
      prepareCollectionForSync(v('https://v2.test')).files
    );
    // B syncs again with no edits: nothing is uploaded.
    const before = provider.objects.size;
    const again = (await syncCollection({
      provider,
      binding: { ...binding, lastSyncedEtag: pulled.etag },
      collection: applied.collection,
      base: pulled.newBase,
    })) as SyncSuccess;
    expect(again.revision).toBe(a2.revision);
    expect(provider.objects.size).toBe(before);
    expect(provider.manifest?.value.revision).toBe(a2.revision);
  });

  describe('a local secret on a node the remote renamed, moved or removed (B2)', () => {
    const secretReq = () => http('r1', 'Login', basic('me', 'LOCALPW'));
    const inFolder = (name: string, items: CollectionItem[]) =>
      ({ id: `f-${name}`, name, type: 'folder', items }) as unknown as CollectionItem;
    const cases: Array<[string, Collection, Collection]> = [
      [
        'renamed and sent elsewhere',
        coll([secretReq()]),
        coll([http('r1', 'Login v2', { ...basic('me', 'LOCALPW'), url: 'https://other.test' })]),
      ],
      [
        'moved',
        coll([inFolder('Auth', [secretReq()]), inFolder('Other', [])]),
        coll([inFolder('Auth', []), inFolder('Other', [secretReq()])]),
      ],
      ['deleted', coll([secretReq(), http('r9', 'Keep')]), coll([http('r9', 'Keep')])],
    ];
    for (const [name, local, remote] of cases) {
      it(`asks before dropping it when ${name}`, () => {
        const held = reconcilePulledCollection(local, pull(remote));
        const removed = held.conflicts.filter((c) => c.kind === 'removed');
        expect(removed.length).toBeGreaterThan(0);
        const keep = reconcilePulledCollection(
          local,
          pull(remote),
          Object.fromEntries(held.conflicts.map((c) => [c.id, 'local' as const]))
        );
        expect(keep.conflicts).toEqual([]);
        expect(json(keep.collection)).toContain('LOCALPW');
        const drop = reconcilePulledCollection(
          local,
          pull(remote),
          Object.fromEntries(held.conflicts.map((c) => [c.id, 'remote' as const]))
        );
        expect(drop.conflicts).toEqual([]);
        expect(json(drop.collection)).not.toContain('LOCALPW');
      });
    }

    // Until 1.30 these two read as "removed": keeping the secret meant a second copy.
    it('a request that only has a new name is changed, not removed, and keeps its secret', () => {
      const local = coll([secretReq()]);
      const remote = pull(coll([http('r1', 'Login v2', basic('me', 'LOCALPW'))]));
      const held = reconcilePulledCollection(local, remote);
      expect(held.conflicts).toMatchObject([{ kind: 'item', label: 'Login v2', blanks: [] }]);
      const taken = reconcilePulledCollection(local, remote, {
        [held.conflicts[0]?.id ?? '']: 'remote',
      });
      expect(taken.collection.items.map((i) => [i.id, i.name])).toEqual([['r1', 'Login v2']]);
      expect(json(taken.collection)).toContain('LOCALPW');
    });

    it('a renamed folder keeps the requests in it, secrets included, without a question', () => {
      const local = coll([inFolder('Auth', [secretReq()])]);
      const result = reconcilePulledCollection(
        local,
        pull(coll([inFolder('Auth2', [secretReq()])]))
      );
      expect(result.conflicts).toEqual([]);
      expect(result.collection.items.map((i) => [i.id, i.name])).toEqual([['f-Auth', 'Auth2']]);
      expect(result.collection.items[0]?.items?.[0]).toBe(local.items[0]?.items?.[0]);
    });
  });

  describe('private variables on a node the remote renamed (round 4 M-1)', () => {
    for (const secret of [false, true]) {
      it(`keeps a private${secret ? ' secret' : ''} variable under the new name`, () => {
        const folder = (name: string, withPrivate: boolean) =>
          ({
            id: 'f1',
            name,
            type: 'folder',
            variables: withPrivate
              ? [
                  {
                    id: 'v1',
                    key: 'mine',
                    value: 'PRIVATEVAL',
                    enabled: true,
                    private: true,
                    secret,
                  },
                ]
              : [],
            items: [http('r1', 'Get')],
          }) as unknown as CollectionItem;
        const local = coll([folder('Auth', true)]);
        const remote = coll([folder('Auth2', false)]);
        const held = reconcilePulledCollection(local, pull(remote));
        expect(held.conflicts.map((c) => c.kind)).toEqual(secret ? ['folder'] : []);
        const taken = reconcilePulledCollection(
          local,
          pull(remote),
          Object.fromEntries(held.conflicts.map((c) => [c.id, 'remote' as const]))
        );
        expect(taken.collection.items.map((i) => i.name)).toEqual(['Auth2']);
        expect(json(taken.collection)).toContain('PRIVATEVAL');
      });
    }
  });

  it('round 4 nits: folder notice lists only its own slots; crafted names do not collide; unchanged folders keep their node', () => {
    const folder = (name: string, token: string, items: CollectionItem[], id = `f-${name}`) =>
      ({
        id,
        name,
        type: 'folder',
        auth: { type: 'bearer', bearer: { token } },
        items,
      }) as unknown as CollectionItem;
    const local = coll([folder('F', 'FOLDERTOKEN', [http('r1', 'Child', basic('me', 'CHILDPW'))])]);
    const remote = coll([
      folder('F', 'FOLDERTOKEN', [http('r1', 'Child', basic('me', 'CHILDPW'))]),
    ]);
    const changedRemote = coll([
      {
        ...folder('F', 'FOLDERTOKEN', [http('r1', 'Child', basic('me', 'CHILDPW'))]),
        auth: { type: 'basic', basic: { username: 'peer', password: '' } },
      } as unknown as CollectionItem,
    ]);
    const held = reconcilePulledCollection(local, pull(changedRemote));
    const folderConflict = held.conflicts.find((c) => c.kind === 'folder');
    expect(folderConflict).toBeDefined();
    const taken = reconcilePulledCollection(local, pull(changedRemote), {
      [folderConflict?.id ?? '']: 'remote',
    });
    expect(taken.blanked.find((b) => b.kind === 'folder')?.fields).toEqual(['auth.bearer.token']);

    // Unchanged pull: the folder node itself is kept (bags not staled).
    const same = reconcilePulledCollection(local, pull(remote));
    expect(same.collection.items[0]).toBe(local.items[0]);

    // Crafted names must not produce colliding conflict ids.
    const crafted = coll([
      folder('a', 'T1', [http('r1', 'b', basic('x', 'PW1'))], 'fa'),
      folder('a#0/request:b', 'T2', [], 'fb'),
    ]);
    const craftedRemote = coll([
      folder(
        'a',
        'T1-changed',
        [http('r1', 'b', { ...basic('x', 'PW1'), url: 'https://c.test' })],
        'fa'
      ),
      {
        ...folder('a#0/request:b', 'T2', [], 'fb'),
        variables: [{ id: 'v1', key: 'region', value: 'eu', enabled: true }],
      } as unknown as CollectionItem,
    ]);
    const ids = reconcilePulledCollection(crafted, pull(craftedRemote)).conflicts.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(1);
  });

  describe('private variables on ambiguous same-name twins (round 5 M-1)', () => {
    const priv = [{ id: 'v1', key: 'mine', value: 'PRIVATEVAL', enabled: true, private: true }];
    const region = [{ id: 'v2', key: 'region', value: 'eu', enabled: true }];
    const folder = (id: string, variables: unknown[], url = 'https://api.test/x') =>
      ({
        id,
        name: 'Auth',
        type: 'folder',
        variables,
        items: [http(`${id}-r`, 'Get', { url })],
      }) as unknown as CollectionItem;
    const keepAll = (local: Collection, remote: Collection) => {
      const held = reconcilePulledCollection(local, remote);
      return {
        held,
        kept: reconcilePulledCollection(
          local,
          remote,
          Object.fromEntries(held.conflicts.map((c) => [c.id, 'local' as const]))
        ),
      };
    };

    it('probe 1: a peer edits Auth and adds a second Auth sibling', () => {
      const local = coll([folder('f1', priv)]);
      // The sibling differs from the local Auth too, so neither is an untouched match.
      const other = [{ id: 'v3', key: 'other', value: '1', enabled: true }];
      const remote = pull(coll([folder('f1', region), folder('f2', other, 'https://api.test/y')]));
      const { held, kept } = keepAll(local, remote);
      expect(held.conflicts.map((c) => c.kind)).toEqual(['folder']);
      expect(json(held.collection)).toContain('PRIVATEVAL');
      expect(json(kept.collection)).toContain('PRIVATEVAL');
    });

    it('probe 2: two local Auth twins, one with a private variable, both changed remotely', () => {
      const local = coll([folder('f1', priv), folder('f2', [])]);
      const remote = pull(
        coll([
          folder('f1', region, 'https://api.test/a'),
          folder('f2', region, 'https://api.test/b'),
        ])
      );
      const { held, kept } = keepAll(local, remote);
      expect(held.conflicts.map((c) => c.kind)).toEqual(['folder']);
      expect(json(kept.collection)).toContain('PRIVATEVAL');
    });
  });

  it('round 5: names with lone surrogates do not throw and keep distinct ids', () => {
    const local = coll([
      http('r1', '\uD800', basic('me', 'PW1')),
      http('r2', '\uD801', basic('me', 'PW2')),
      http('r3', '%uD800', basic('me', 'PW3')),
    ]);
    const held = reconcilePulledCollection(local, pull(coll([])));
    const ids = held.conflicts.map((c) => c.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });
});
