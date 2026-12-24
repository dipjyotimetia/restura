import { describe, expect, it } from 'vitest';
import type { AuthConfig, CollectionItem, HttpRequest } from '@/types';
import { flattenRunnables, skippedRunItemsNotice } from '../flattenRunnables';

function req(id: string, name: string, pre?: string, test?: string): CollectionItem {
  const request: HttpRequest = {
    id,
    name,
    type: 'http',
    method: 'GET',
    url: 'https://x',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...(pre ? { preRequestScript: pre } : {}),
    ...(test ? { testScript: test } : {}),
  };
  return { id, name, type: 'request', request };
}

describe('flattenRunnables — effective script combining', () => {
  it('threads outer-to-inner folder variables to each descendant request', () => {
    const items: CollectionItem[] = [
      {
        id: 'outer',
        name: 'Outer',
        type: 'folder',
        variables: [{ id: 'outer-v', key: 'host', value: 'outer', enabled: true }],
        items: [
          {
            id: 'inner',
            name: 'Inner',
            type: 'folder',
            variables: [{ id: 'inner-v', key: 'host', value: 'inner', enabled: true }],
            items: [req('r1', 'R')],
          },
        ],
      },
    ];

    expect(flattenRunnables(items)[0]?.folderVariables).toEqual([
      [{ id: 'outer-v', key: 'host', value: 'outer', enabled: true }],
      [{ id: 'inner-v', key: 'host', value: 'inner', enabled: true }],
    ]);
  });

  it('combines collection -> folder -> request pre-request scripts in order', () => {
    const items: CollectionItem[] = [
      {
        id: 'f1',
        name: 'Folder',
        type: 'folder',
        preRequestScript: 'FOLDER_PRE',
        items: [req('r1', 'Req', 'REQUEST_PRE')],
      },
    ];
    const runnables = flattenRunnables(items, undefined, { preRequestScript: 'COLLECTION_PRE' });
    expect(runnables).toHaveLength(1);
    expect(runnables[0]!.request.preRequestScript).toBe(
      '{\nCOLLECTION_PRE\n}\n{\nFOLDER_PRE\n}\n{\nREQUEST_PRE\n}'
    );
  });

  it('combines test scripts parent-to-child as well', () => {
    const items: CollectionItem[] = [
      {
        id: 'f1',
        name: 'F',
        type: 'folder',
        testScript: 'FOLDER_TEST',
        items: [req('r1', 'R', undefined, 'REQ_TEST')],
      },
    ];
    const runnables = flattenRunnables(items, undefined, { testScript: 'COLLECTION_TEST' });
    expect(runnables[0]!.request.testScript).toBe(
      '{\nCOLLECTION_TEST\n}\n{\nFOLDER_TEST\n}\n{\nREQ_TEST\n}'
    );
  });

  it('leaves a request script untouched when there are no ancestor scripts', () => {
    const runnables = flattenRunnables([req('r1', 'R', 'ONLY_REQ')]);
    expect(runnables[0]!.request.preRequestScript).toBe('ONLY_REQ');
    expect(runnables[0]!.request.testScript).toBeUndefined();
  });

  it('applies ancestor folder scripts when running a nested folder subtree', () => {
    const items: CollectionItem[] = [
      {
        id: 'outer',
        name: 'Outer',
        type: 'folder',
        preRequestScript: 'OUTER_PRE',
        variables: [{ id: 'outer-v', key: 'host', value: 'outer', enabled: true }],
        items: [
          {
            id: 'inner',
            name: 'Inner',
            type: 'folder',
            preRequestScript: 'INNER_PRE',
            variables: [{ id: 'inner-v', key: 'host', value: 'inner', enabled: true }],
            items: [req('r1', 'R', 'REQ_PRE')],
          },
        ],
      },
    ];
    const runnables = flattenRunnables(items, 'inner', { preRequestScript: 'COLLECTION_PRE' });
    expect(runnables).toHaveLength(1);
    expect(runnables[0]!.request.preRequestScript).toBe(
      '{\nCOLLECTION_PRE\n}\n{\nOUTER_PRE\n}\n{\nINNER_PRE\n}\n{\nREQ_PRE\n}'
    );
    expect(runnables[0]!.folderPath).toEqual(['Outer', 'Inner']);
    expect(runnables[0]!.folderVariables).toEqual([
      [{ id: 'outer-v', key: 'host', value: 'outer', enabled: true }],
      [{ id: 'inner-v', key: 'host', value: 'inner', enabled: true }],
    ]);
  });

  it('returns [] for an unknown folder id', () => {
    expect(flattenRunnables([req('r1', 'R')], 'missing')).toEqual([]);
  });
});

describe('flattenRunnables — inherited auth threading', () => {
  const collectionAuth: AuthConfig = { type: 'bearer', bearer: { token: 'COLLECTION' } };
  const folderAuth: AuthConfig = { type: 'bearer', bearer: { token: 'FOLDER' } };
  const innerAuth: AuthConfig = { type: 'bearer', bearer: { token: 'INNER' } };

  function folder(id: string, items: CollectionItem[], auth?: AuthConfig): CollectionItem {
    return { id, name: id, type: 'folder', items, ...(auth ? { auth } : {}) };
  }

  it('threads the collection-level auth to root requests', () => {
    const runnables = flattenRunnables([req('r1', 'R')], undefined, undefined, collectionAuth);
    expect(runnables[0]!.inheritedAuth).toEqual(collectionAuth);
  });

  it('nearest ancestor folder auth wins over collection auth', () => {
    const items = [folder('f1', [req('r1', 'R')], folderAuth)];
    const runnables = flattenRunnables(items, undefined, undefined, collectionAuth);
    expect(runnables[0]!.inheritedAuth).toEqual(folderAuth);
  });

  it('inner folder auth overrides outer folder auth', () => {
    const items = [folder('outer', [folder('inner', [req('r1', 'R')], innerAuth)], folderAuth)];
    const runnables = flattenRunnables(items, undefined, undefined, collectionAuth);
    expect(runnables[0]!.inheritedAuth).toEqual(innerAuth);
  });

  it('a folder without auth passes the ancestor auth through', () => {
    const items = [folder('outer', [folder('inner', [req('r1', 'R')])], folderAuth)];
    const runnables = flattenRunnables(items, undefined, undefined, collectionAuth);
    expect(runnables[0]!.inheritedAuth).toEqual(folderAuth);
  });

  it("a folder with auth.type 'none' does not mask the ancestor auth", () => {
    const items = [folder('f1', [req('r1', 'R')], { type: 'none' })];
    const runnables = flattenRunnables(items, undefined, undefined, collectionAuth);
    expect(runnables[0]!.inheritedAuth).toEqual(collectionAuth);
  });

  it('a folder run inherits auth from folders above the target', () => {
    const items = [folder('outer', [folder('inner', [req('r1', 'R')])], folderAuth)];
    const runnables = flattenRunnables(items, 'inner', undefined, collectionAuth);
    expect(runnables[0]!.inheritedAuth).toEqual(folderAuth);
  });

  it('inheritedAuth is undefined when nothing applies', () => {
    expect(flattenRunnables([req('r1', 'R')])[0]!.inheritedAuth).toBeUndefined();
  });
});

describe('flattenRunnables — Postman send guard (#1232)', () => {
  const bearer: AuthConfig = { type: 'bearer', bearer: { token: 't' } };
  const items = (): CollectionItem[] => [
    {
      id: 'nf',
      name: 'NF',
      type: 'folder',
      _postman: { noauth: true },
      items: [req('c', 'Child')],
    } as CollectionItem,
    req('ok', 'Ok'),
  ];

  it('a folder run below a noauth folder flags the child and withholds the inherited auth', () => {
    const [child] = flattenRunnables(items(), 'nf', undefined, bearer);
    expect(child?.blocked).toMatch(/inherited from "NF"/);
    expect(child?.inheritedAuth).toEqual({ type: 'none' });
  });

  it('the collection root (name + sidecar) seeds the guard when given', () => {
    const root = { id: 'col', name: 'My API', items: [], auth: bearer };
    const run = flattenRunnables(items(), undefined, undefined, bearer, root);
    expect(run.find((r) => r.name === 'Child')?.blocked).toMatch(/"My API"/);
    expect(run.find((r) => r.name === 'Ok')?.blocked).toBeUndefined();
    expect(run.find((r) => r.name === 'Ok')?.inheritedAuth).toEqual(bearer);
  });

  it('nothing is blocked without a configured auth above', () => {
    expect(flattenRunnables(items()).every((r) => r.blocked === undefined)).toBe(true);
  });
});

describe('skippedRunItemsNotice', () => {
  const preset = (id: string) =>
    ({
      id,
      name: id,
      type: 'request',
      request: { id, type: 'kafka' },
    }) as unknown as CollectionItem;
  const subscription = (id: string): CollectionItem => {
    const item = req(id, id);
    return {
      ...item,
      request: {
        ...(item.request as HttpRequest),
        body: { type: 'graphql', raw: 'subscription { a }' },
      },
    };
  };

  it.each<[string, CollectionItem[], RegExp]>([
    ['nothing', [req('r', 'R')], /^$/],
    ['one preset', [preset('k')], /^1 connection preset \(.*\) skipped .*run\)\.$/],
    ['one subscription', [subscription('s')], /^1 GraphQL subscription skipped/],
    [
      'several of both',
      [preset('k'), preset('m'), subscription('s'), subscription('t')],
      /^2 connection presets .* 2 GraphQL subscriptions skipped/,
    ],
  ])('names what a run leaves out: %s', (_label, items, notice) => {
    expect(skippedRunItemsNotice(items)).toMatch(notice);
  });
});
