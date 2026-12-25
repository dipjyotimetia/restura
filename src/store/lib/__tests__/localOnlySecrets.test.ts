import { beforeEach, describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '@/types';
import {
  forgetSecretsOnDisk,
  hasLocalOnlySecrets,
  holdsSecrets,
  noteRewrittenFiles,
  readSecretsOnDisk,
} from '../localOnlySecrets';

const bearer = (token: string) => ({ type: 'bearer' as const, bearer: { token } });
const request = (id: string, token: string): CollectionItem => ({
  id,
  name: id,
  type: 'request',
  request: {
    id: `${id}-r`,
    name: id,
    type: 'http',
    method: 'GET',
    url: 'https://a.test',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: bearer(token),
  },
});
const shop = (rootToken: string, ...items: CollectionItem[]): Collection => ({
  id: 'c',
  name: 'Shop',
  auth: bearer(rootToken),
  items,
});
const load = (collection: Collection) => readSecretsOnDisk(collection)();

describe('secrets that only this window holds', () => {
  beforeEach(() => forgetSecretsOnDisk('c'));

  it('are not the ones in the files that were loaded', () => {
    const collection = shop('ROOT', { ...request('a', 'A'), items: [request('b', 'B')] });
    expect(hasLocalOnlySecrets(collection)).toBe(true);
    load(collection);
    expect(hasLocalOnlySecrets(collection)).toBe(false);
    expect(holdsSecrets(collection)).toBe(true);
    // Another value, or one in another place, is.
    expect(hasLocalOnlySecrets({ ...collection, auth: bearer('NEW') })).toBe(true);
    const moved = shop('ROOT', request('a', 'A'), request('new', 'B'));
    expect(hasLocalOnlySecrets(moved)).toBe(true);
  });

  it('are never a reference to a variable', () => {
    expect(hasLocalOnlySecrets(shop('Bearer {{token}}', request('a', '{{a}}{{b}}')))).toBe(false);
  });

  it('follow an item to the id it has in the open collection', () => {
    const fromDisk = shop('', request('fresh', 'A'));
    const note = readSecretsOnDisk(fromDisk);
    (fromDisk.items[0] as CollectionItem).id = 'open';
    note();
    expect(hasLocalOnlySecrets(shop('', request('open', 'A')))).toBe(false);
  });

  it('are those whose file a save wrote again, without them', () => {
    const collection = shop('ROOT', request('a', 'A'), request('b', 'B'));
    load(collection);
    noteRewrittenFiles('c', { a: 'a.yaml', b: 'b.yaml' }, ['b.yaml']);
    expect(hasLocalOnlySecrets(shop('ROOT', request('a', 'A')))).toBe(false);
    expect(hasLocalOnlySecrets(shop('', request('b', 'B')))).toBe(true);
    noteRewrittenFiles('c', {}, ['opencollection.yaml']);
    expect(hasLocalOnlySecrets(shop('ROOT'))).toBe(true);
    // Nothing was loaded for this one.
    expect(() => noteRewrittenFiles('other', {}, ['x.yaml'])).not.toThrow();
  });

  it('do not include a "Keep local" variable, which a reload keeps', () => {
    const variable = { id: 'v', key: 'mine', value: 'x', enabled: true, secret: true };
    const folder = { id: 'f', name: 'F', type: 'folder' as const, items: [] };
    const local = (extra: object): Collection => ({
      id: 'c',
      name: 'Shop',
      variables: [{ ...variable, ...extra }],
      items: [{ ...folder, variables: [{ ...variable, ...extra }] }],
    });
    expect(hasLocalOnlySecrets(local({ private: true }))).toBe(false);
    expect(hasLocalOnlySecrets(local({}))).toBe(true);
  });
});
