import { internalToOC } from '@shared/opencollection';
import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem, HttpRequest } from '@/types';
import { duplicateCollection } from '../itemFactory';

const req = (id: string, name: string): CollectionItem => {
  const request: HttpRequest = {
    id: `${id}-req`,
    name,
    type: 'http',
    method: 'GET',
    url: 'https://example.com',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  };
  return { id, name, type: 'request', request };
};

const source: Collection = {
  id: 'col-1',
  name: 'My API',
  description: 'desc',
  auth: { type: 'bearer', bearer: { token: 't' } },
  variables: [{ id: 'v1', key: 'base', value: 'https://x', enabled: true }],
  items: [
    {
      id: 'f1',
      name: 'Folder',
      type: 'folder',
      items: [req('r1', 'Nested')],
    },
    req('r2', 'Top level'),
  ],
};

describe('duplicateCollection', () => {
  it('drops Postman _postman sidecars from the root and every item (#1199)', () => {
    const withBags = {
      ...source,
      _postman: { protocolProfileBehavior: { strictSSL: false } },
      items: source.items.map((i) => ({ ...i, _postman: { response: [] } })),
    } as Collection;
    const dup = duplicateCollection(withBags, []);
    expect(JSON.stringify(dup)).not.toContain('_postman');
  });

  it('appends " copy" to the name and keeps content', () => {
    const dup = duplicateCollection(source, []);
    expect(dup.name).toBe('My API copy');
    expect(dup.description).toBe('desc');
    // Auth is cloned as-is, SecretRef handle ids included — both collections
    // intentionally share the keychain entry (see duplicateCollection's doc).
    expect(dup.auth).toEqual(source.auth);
    expect(dup.items).toHaveLength(2);
    expect(dup.items[0]!.items![0]!.name).toBe('Nested');
  });

  it('regenerates the collection id and every item/request/variable id', () => {
    const dup = duplicateCollection(source, []);
    expect(dup.id).not.toBe(source.id);

    const collectIds = (items: CollectionItem[]): string[] =>
      items.flatMap((i) => [
        i.id,
        ...(i.request ? [i.request.id] : []),
        ...(i.items ? collectIds(i.items) : []),
      ]);
    const sourceIds = new Set(collectIds(source.items));
    for (const id of collectIds(dup.items)) {
      expect(sourceIds.has(id)).toBe(false);
    }
    expect(dup.variables![0]!.id).not.toBe(source.variables![0]!.id);
    expect(dup.variables![0]!.key).toBe('base');
  });

  it('is a deep copy — mutating the duplicate leaves the source untouched', () => {
    const dup = duplicateCollection(source, []);
    dup.items[0]!.items![0]!.name = 'MUTATED';
    expect(source.items[0]!.items![0]!.name).toBe('Nested');
  });

  it('drops OpenCollection passthrough provenance so exports use duplicate metadata', () => {
    const withProvenance = {
      ...source,
      _oc: {
        opencollection: '1.0.0',
        info: { name: 'My API' },
        items: [],
      },
    } as Collection & { _oc: unknown };

    const dup = duplicateCollection(withProvenance, []);

    expect(internalToOC(dup).info.name).toBe('My API copy');
  });
});

describe('duplicateCollection — folder variables', () => {
  it('gives folder variable rows fresh ids and leaves the source untouched', () => {
    const withFolderVars: Collection = {
      ...source,
      items: [
        {
          id: 'f1',
          name: 'Folder',
          type: 'folder',
          variables: [{ id: 'fv1', key: 'k', value: 'v', enabled: true }],
          items: [
            {
              id: 'f2',
              name: 'Inner',
              type: 'folder',
              variables: [{ id: 'fv2', key: 'k2', value: 'v2', enabled: true }],
              items: [],
            },
          ],
        },
      ],
    };
    const dup = duplicateCollection(withFolderVars, []);
    const outer = dup.items[0];
    const inner = outer?.items?.[0];
    const ids = [outer?.variables?.[0]?.id, inner?.variables?.[0]?.id];
    expect(ids.map((id) => id === 'fv1' || id === 'fv2')).toMatchInlineSnapshot(`
      [
        false,
        false,
      ]
    `);
    expect(withFolderVars.items[0]?.variables?.[0]?.id).toBe('fv1');
  });
});
