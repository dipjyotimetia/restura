import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '../types';
import { layoutFilesToCollection } from './engine-layout';
import { reconcilePulledCollection } from './engine-reconcile';
import { prepareCollectionForSync } from './prepare-collection';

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
const json = (value: unknown) => JSON.stringify(value);

const folder = (id: string, name: string, extra: Req = {}, items: CollectionItem[] = []) =>
  ({ id, name, type: 'folder', items, ...extra }) as unknown as CollectionItem;

describe('reconcilePulledCollection: more take-remote and removal paths', () => {
  it('taking a changed root blanks only its own slots and keeps private variables', () => {
    const root = {
      auth: { type: 'bearer', bearer: { token: 'ROOT-TOKEN' } },
      variables: [{ id: 'v2', key: 'mine', value: 'PRIVATE-VAL', enabled: true, private: true }],
    };
    const local = coll([http('r1', 'Child', basic('me', 'CHILDPW'))], root);
    const remote = coll([http('r1', 'Child', basic('me', 'CHILDPW'))], {
      name: 'Renamed',
      auth: { type: 'basic', basic: { username: 'peer', password: '' } },
    });
    const held = reconcilePulledCollection(local, pull(remote));
    expect(held.conflicts).toEqual([
      { id: 'collection', kind: 'collection', label: 'Team', blanks: ['auth.bearer.token'] },
    ]);
    expect(held.collection.name).toBe('Team');
    const taken = reconcilePulledCollection(local, pull(remote), { collection: 'remote' });
    expect(taken.conflicts).toEqual([]);
    expect(taken.collection.name).toBe('Renamed');
    expect(taken.collection.id).toBe('col-1');
    expect(taken.blanked).toEqual([
      { itemId: 'col-1', kind: 'collection', label: 'Team', fields: ['auth.bearer.token'] },
    ]);
    // The remote has no variables: the private one is appended to an empty list.
    expect(taken.collection.variables?.map((v) => v.key)).toEqual(['mine']);
    // The child item was untouched and keeps its secret.
    expect(json(taken.collection.items)).toContain('CHILDPW');
    const kept = reconcilePulledCollection(local, pull(remote), { collection: 'local' });
    expect(kept.conflicts).toEqual([]);
    expect(kept.collection.name).toBe('Team');
    expect(json(kept.collection.auth)).toContain('ROOT-TOKEN');
  });

  it('names header and auth slots by key when a request is taken from the remote', () => {
    const over = (url: string) => ({
      url,
      headers: [{ id: 'h1', key: 'Authorization', value: 'Bearer LOCAL-TOKEN', enabled: true }],
      ...basic('me', 'LOCALPW'),
    });
    const local = coll([http('r1', 'Login', over('https://api.test/a'))]);
    const remote = coll([http('r1', 'Login', over('https://other.test/a'))]);
    const held = reconcilePulledCollection(local, pull(remote));
    const taken = reconcilePulledCollection(local, pull(remote), {
      [held.conflicts[0]?.id ?? '']: 'remote',
    });
    expect(taken.blanked).toHaveLength(1);
    expect(taken.blanked[0]?.fields).toEqual(
      expect.arrayContaining(['auth.basic.password', 'headers[Authorization].value'])
    );
    expect(json(taken.collection)).not.toContain('LOCAL-TOKEN');
  });

  it('taking a changed folder blanks its own auth but not its children', () => {
    const local = coll([
      folder('f1', 'Users', { auth: { type: 'bearer', bearer: { token: 'FOLDER-TOKEN' } } }, [
        http('r1', 'Get', basic('me', 'CHILDPW')),
      ]),
    ]);
    const remote = coll([
      folder(
        'f1',
        'Users',
        {
          auth: { type: 'bearer', bearer: { token: 'FOLDER-TOKEN' } },
          // Could read the token: it is not handed over without the user.
          preRequestScript: 'rs.request.url',
        },
        [http('r1', 'Get', basic('me', 'CHILDPW'))]
      ),
    ]);
    const held = reconcilePulledCollection(local, pull(remote));
    expect(held.conflicts.map((c) => [c.kind, c.label])).toEqual([['folder', 'Users']]);
    const taken = reconcilePulledCollection(local, pull(remote), {
      [held.conflicts[0]?.id ?? '']: 'remote',
    });
    expect(taken.blanked).toEqual([
      { itemId: 'f1', kind: 'folder', label: 'Users', fields: ['auth.bearer.token'] },
    ]);
    expect(json(taken.collection)).toContain('CHILDPW');
  });

  it('asks before dropping a folder whose nested folder holds a private variable', () => {
    const nested = (name: string) =>
      folder('outer', name, {}, [
        folder('inner', 'Inner', {
          variables: [{ id: 'v', key: 'k', value: 'NESTED-PRIVATE', enabled: true, private: true }],
        }),
      ]);
    const local = coll([nested('Outer')]);
    const remote = coll([folder('outer', 'Renamed', {}, [folder('inner', 'Inner')])]);
    const held = reconcilePulledCollection(local, pull(remote));
    expect(held.conflicts.map((c) => [c.kind, c.label])).toEqual([['removed', 'Outer']]);
    const keep = reconcilePulledCollection(local, pull(remote), {
      [held.conflicts[0]?.id ?? '']: 'local',
    });
    expect(keep.collection.items.map((i) => i.name)).toEqual(['Renamed', 'Outer']);
    expect(json(keep.collection)).toContain('NESTED-PRIVATE');
  });

  it('drops a renamed node with no secrets and no private variables without asking', () => {
    const local = coll([folder('f', 'Old', {}, [http('r1', 'Get')])]);
    const remote = coll([folder('f', 'New', {}, [http('r1', 'Get')])]);
    const result = reconcilePulledCollection(local, pull(remote));
    expect(result.conflicts).toEqual([]);
    expect(result.collection.items.map((i) => i.name)).toEqual(['New']);
  });
});
