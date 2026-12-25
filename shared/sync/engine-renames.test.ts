import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '../types';
import { type SyncBase, type SyncSuccess, syncCollection } from './engine';
import { reconcilePulledCollection } from './engine-reconcile';
import { alignRenames } from './engine-renames';
import {
  type CollectionSyncProvider,
  type RemoteRef,
  SyncConflictError,
  type SyncManifest,
} from './types';

class Bucket implements CollectionSyncProvider {
  readonly channel = 's3' as const;
  objects = new Map<string, Uint8Array>();
  manifest: RemoteRef | null = null;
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
  async putManifest(manifest: SyncManifest, { ifMatch }: { ifMatch: string | null }) {
    if ((this.manifest?.etag ?? null) !== ifMatch) throw new SyncConflictError(ifMatch, null);
    this.manifest = { value: structuredClone(manifest), etag: `"${manifest.revision}"` };
    return this.manifest.etag;
  }
}

/** One person's app: its collection and what it last synced. */
class Device {
  private base: SyncBase = {};
  private etag: string | undefined;
  private readonly bucket: Bucket;
  collection: Collection;
  constructor(bucket: Bucket, collection: Collection) {
    this.bucket = bucket;
    this.collection = collection;
  }
  async sync(resolutions?: Parameters<typeof syncCollection>[0]['resolutions']) {
    const result = await syncCollection({
      provider: this.bucket,
      binding: {
        collectionId: 'c',
        channel: 's3',
        location: '',
        encrypt: false,
        ...(this.etag ? { lastSyncedEtag: this.etag } : {}),
      },
      collection: this.collection,
      base: this.base,
      ...(resolutions ? { resolutions } : {}),
    });
    if (result.status === 'conflicts') return result.conflicts;
    const done: SyncSuccess = result;
    if (done.pulledCollection) {
      const reconciled = reconcilePulledCollection(this.collection, done.pulledCollection);
      expect(reconciled.conflicts).toEqual([]);
      this.collection = reconciled.collection;
    }
    this.base = done.newBase;
    this.etag = done.etag;
    return [];
  }
  edit(change: (items: CollectionItem[]) => CollectionItem[]) {
    this.collection = { ...this.collection, items: change(this.collection.items) };
  }
}

const header = (key: string) => ({ id: key, key, value: 'x', enabled: true });
const http = (id: string, name: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    name,
    type: 'request',
    request: {
      id,
      name,
      type: 'http',
      method: 'GET',
      url: `https://api.test/${id}`,
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
      ...over,
    },
  }) as unknown as CollectionItem;
const folder = (name: string, items: CollectionItem[]) =>
  ({
    id: `f-${name}`,
    name,
    type: 'folder',
    items,
    variables: [{ id: 'v', key: 'region', value: 'eu', enabled: true }],
  }) as unknown as CollectionItem;
const with_ = (item: CollectionItem | undefined, over: Record<string, unknown>) =>
  ({ ...item, request: { ...item?.request, ...over } }) as unknown as CollectionItem;

/** Folder and request names with their folder's variables, as the sidebar would show them. */
const tree = (items: CollectionItem[] = []): unknown[] =>
  items.map((item) =>
    item.type === 'folder'
      ? [item.name, item.variables?.map((v) => v.key), tree(item.items)]
      : item.name
  );
const requestIn = (device: Device, name: string) =>
  device.collection.items
    .flatMap((item) => item.items ?? [item])
    .find((item) => item.name === name) as
    | { id: string; request: { url: string; headers: Array<{ key: string }> } }
    | undefined;

async function team() {
  const bucket = new Bucket();
  const start = {
    id: 'c',
    name: 'Shop',
    items: [folder('Users', [http('get', 'Get user'), http('list', 'List users')])],
  } as Collection;
  const alice = new Device(bucket, start);
  const bob = new Device(bucket, structuredClone(start));
  await alice.sync();
  await bob.sync();
  return { alice, bob };
}

describe('bucket sync follows renames', () => {
  it('a folder renamed here, edited and added to there, stays one folder', async () => {
    const { alice, bob } = await team();
    alice.edit(([users]) => [
      {
        ...users,
        name: 'People',
        items: [with_(users?.items?.[0], { url: 'https://api.test/v2' }), users?.items?.[1]],
      } as CollectionItem,
    ]);
    bob.edit(([users]) => [
      {
        ...users,
        items: [
          with_(users?.items?.[0], { headers: [header('X-Bob')] }),
          users?.items?.[1],
          http('new', 'Bob new'),
        ],
      } as CollectionItem,
    ]);
    const before = requestIn(bob, 'Bob new')?.id;
    expect(await alice.sync()).toEqual([]);
    expect(await bob.sync()).toEqual([]);
    expect(await alice.sync()).toEqual([]);
    for (const device of [alice, bob]) {
      expect(tree(device.collection.items)).toEqual([
        ['People', ['region'], ['Get user', 'List users', 'Bob new']],
      ]);
      const user = requestIn(device, 'Get user');
      expect(user?.request.url).toBe('https://api.test/v2');
      expect(user?.request.headers.map((h) => h.key)).toEqual(['X-Bob']);
    }
    // The same items as before for open tabs.
    expect(requestIn(bob, 'Bob new')?.id).toBe(before);
    expect(bob.collection.items[0]?.id).toBe('f-Users');
  });

  it('a request renamed here and edited there is one request', async () => {
    const { alice, bob } = await team();
    const rename = (name: string) => (items: CollectionItem[]) =>
      items.map(
        (users) =>
          ({
            ...users,
            items: users.items?.map((item) =>
              item.name === 'Get user' ? { ...with_(item, { name }), name } : item
            ),
          }) as CollectionItem
      );
    alice.edit(rename('Fetch user'));
    bob.edit(([users]) => [
      {
        ...users,
        items: [with_(users?.items?.[0], { headers: [header('X-Bob')] }), users?.items?.[1]],
      } as CollectionItem,
    ]);
    expect(await alice.sync()).toEqual([]);
    expect(await bob.sync()).toEqual([]);
    expect(tree(bob.collection.items)).toEqual([
      ['Users', ['region'], ['Fetch user', 'List users']],
    ]);
    expect(requestIn(bob, 'Fetch user')?.request.headers).toHaveLength(1);
  });

  it('two new names for one request are a conflict on the name, and either can win', async () => {
    const { alice, bob } = await team();
    const rename = (device: Device, name: string) =>
      device.edit(([users]) => [
        {
          ...users,
          items: [{ ...with_(users?.items?.[0], { name }), name }, users?.items?.[1]],
        } as CollectionItem,
      ]);
    rename(alice, 'Fetch user');
    rename(bob, 'Read user');
    expect(await alice.sync()).toEqual([]);
    const [conflict, ...others] = await bob.sync();
    expect(others).toEqual([]);
    expect(conflict?.structured?.conflicts.map((c) => c.path)).toEqual(['/info/name']);
    const { path = '', remote = '', remoteSha256 = null, localSha256 = null } = conflict ?? {};
    expect(path).toBe('users/read-user.yaml');
    const answers = { [path]: { content: remote, remoteSha256, localSha256 } };
    expect(await bob.sync(answers)).toEqual([]);
    expect(tree(bob.collection.items)).toEqual([
      ['Users', ['region'], ['Fetch user', 'List users']],
    ]);
  });

  it('a request added to a folder that was deleted there brings the folder back whole', async () => {
    const { alice, bob } = await team();
    alice.edit(() => [http('other', 'Other')]);
    bob.edit(([users]) => [
      { ...users, items: [...(users?.items ?? []), http('new', 'Bob new')] } as CollectionItem,
    ]);
    await alice.sync();
    expect(await bob.sync()).toEqual([]);
    expect(tree(bob.collection.items)).toContainEqual(['Users', ['region'], ['Bob new']]);
  });
});

describe('alignRenames', () => {
  const doc = (name: string, url: string, more = '') =>
    `info:\n  name: ${name}\n  type: http\nhttp:\n  method: GET\n  url: ${url}\n${more}`;
  const files = (record: Record<string, string>) => new Map(Object.entries(record));
  const paths = (map: ReadonlyMap<string, string>) => [...map.keys()].sort();

  it('changes nothing when nothing was renamed', () => {
    const base = files({ 'a.yaml': doc('A', 'a') });
    const aligned = alignRenames(base, base, base);
    expect(aligned.base).toBe(base);
    expect(aligned.remotePath('a.yaml')).toBe('a.yaml');
  });

  it('combines a folder renamed on one side with a request renamed on the other', () => {
    const base = files({ 'u/a.yaml': doc('A', 'a'), 'u/b.yaml': doc('B', 'b') });
    const local = files({ 'p/a.yaml': doc('A', 'a'), 'p/b.yaml': doc('B', 'b') });
    const remote = files({ 'u/z.yaml': doc('Z', 'a'), 'u/b.yaml': doc('B', 'b') });
    const aligned = alignRenames(base, local, remote);
    for (const side of [aligned.base, aligned.local, aligned.remote]) {
      expect(paths(side)).toEqual(['p/b.yaml', 'p/z.yaml']);
    }
    expect(aligned.remotePath('p/z.yaml')).toBe('u/z.yaml');
  });

  it('follows a folder renamed inside a renamed folder, and one moved out of its folder', () => {
    const inner = { 'x.yaml': doc('X', 'x'), 'y.yaml': doc('Y', 'y') };
    const under = (folder: string) =>
      Object.fromEntries(Object.entries(inner).map(([name, text]) => [`${folder}/${name}`, text]));
    const base = files({ ...under('u/in'), 'u/a.yaml': doc('A', 'a') });
    const nested = files({ ...under('p/deep'), 'p/a.yaml': doc('A', 'a') });
    const added = files({ ...Object.fromEntries(base), 'u/in/new.yaml': doc('N', 'n') });
    expect(paths(alignRenames(base, nested, added).remote)).toContain('p/deep/new.yaml');
    const movedOut = files({ ...under('in'), 'u/a.yaml': doc('A', 'a') });
    expect(paths(alignRenames(base, added, movedOut).local)).toContain('in/new.yaml');
  });

  it.each([
    ['another address', { 'z.yaml': doc('Z', 'other', 'settings:\n  timeout: 5\n') }],
    ['two that fit equally well', { 'y.yaml': doc('Y', 'a'), 'z.yaml': doc('Z', 'a') }],
    ['a file that is not YAML', { 'z.yaml': 'a: [' }],
  ])('does not take a new request for the deleted one: %s', (_why, now) => {
    const base = files({ 'a.yaml': doc('A', 'a', 'settings:\n  timeout: 5\n') });
    expect(alignRenames(base, files(now), base).remote).toBe(base);
  });

  it('does not take a new folder for a deleted one because both hold a "Get"', () => {
    const base = files({ 'u/get.yaml': doc('Get', 'u') });
    expect(alignRenames(base, files({ 'o/get.yaml': doc('Get', 'o') }), base).base).toBe(base);
  });

  it('keeps to the plain merge when two files would land on one path', () => {
    const base = files({ 'u/a.yaml': doc('A', 'a'), 'u/b.yaml': doc('B', 'b') });
    const local = files({ ...Object.fromEntries(base), 'p/a.yaml': doc('A', 'mine') });
    const remote = files({ 'p/a.yaml': doc('A', 'a'), 'p/b.yaml': doc('B', 'b') });
    expect(alignRenames(base, local, remote).local).toBe(local);
  });

  it('two folders each moved into the other stay where they were', () => {
    const pair = (a: string, b: string) =>
      files({
        [`${a}/1.yaml`]: doc('1', 'one'),
        [`${a}/2.yaml`]: doc('2', 'two'),
        [`${b}/3.yaml`]: doc('3', 'three'),
        [`${b}/4.yaml`]: doc('4', 'four'),
      });
    const aligned = alignRenames(pair('a', 'b'), pair('b/a', 'b'), pair('a', 'a/b'));
    expect(aligned.base.size).toBe(4);
    expect(paths(aligned.local)).toEqual(paths(aligned.remote));
  });
});
