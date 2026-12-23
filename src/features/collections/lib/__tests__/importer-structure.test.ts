import { describe, expect, it } from 'vitest';
import type { CollectionItem, HttpRequest } from '@/types';
import { importBrunoCollection } from '../importers/bruno';
import { parseHarImport } from '../importers/har';
import { importHoppscotchCollection, isHoppscotchEnvironment } from '../importers/hoppscotch';
import { importHttpFile } from '../importers/http-file';
import { importInsomniaCollection } from '../importers/insomnia';

const requestIn = (item: CollectionItem | undefined): HttpRequest => {
  if (!item?.request) throw new Error('no request');
  return item.request as HttpRequest;
};
const names = (items: CollectionItem[] | undefined) => items?.map((item) => item.name);

describe('Hoppscotch collections with variables (schema v10+)', () => {
  const hoppRequest = {
    v: '17',
    name: 'Req',
    method: 'GET',
    endpoint: 'https://a.test',
    preRequestScript: 'own();',
    testScript: 'ownTest();',
    requestVariables: [{ key: 'id', value: '1', active: true }],
  };
  const source = {
    v: 12,
    name: 'API',
    variables: [
      { key: 'host', initialValue: 'a.test', currentValue: 'b.test', secret: false },
      { key: 'token', initialValue: 'hunter2', currentValue: '', secret: true },
    ],
    preRequestScript: 'outer();',
    testScript: 'outerTest();',
    requests: [],
    folders: [
      {
        name: 'Users',
        variables: [{ key: 'path', initialValue: '/users' }],
        preRequestScript: 'inner();',
        testScript: 'innerTest();',
        requests: [hoppRequest],
      },
    ],
  };

  it('is a collection, never an environment', () => {
    expect(isHoppscotchEnvironment(source)).toBe(false);
    expect(isHoppscotchEnvironment({ name: 'Dev', variables: [] })).toBe(true);
  });

  it('imports collection and folder variables, dropping secret values', () => {
    const { collection, warnings } = importHoppscotchCollection(source);
    expect(collection.variables?.map((v) => [v.key, v.value, v.secret])).toEqual([
      ['host', 'b.test', undefined],
      ['token', '', true],
    ]);
    expect(collection.items[0]?.variables?.map((v) => [v.key, v.value])).toEqual([
      ['path', '/users'],
    ]);
    expect(JSON.stringify({ collection, warnings })).not.toContain('hunter2');
    expect(warnings).toContainEqual(expect.objectContaining({ construct: 'secret-variable' }));
  });

  it('uses the initial value when the current one was exported blank', () => {
    const variables = [{ key: 'base', initialValue: 'https://x', currentValue: '', secret: false }];
    const { collection } = importHoppscotchCollection({ ...source, variables });
    expect(collection.variables?.[0]?.value).toBe('https://x');
  });

  it('runs every ancestor script, outside in before the request and inside out after', () => {
    const { collection, warnings } = importHoppscotchCollection(source);
    const request = requestIn(collection.items[0]?.items?.[0]);
    expect(request.preRequestScript).toMatch(/outer\(\)[\s\S]*inner\(\)[\s\S]*own\(\)/);
    expect(request.testScript).toMatch(/ownTest\(\)[\s\S]*innerTest\(\)[\s\S]*outerTest\(\)/);
    expect(warnings).toContainEqual(expect.objectContaining({ construct: 'request-variables' }));
  });
});

describe('Bruno body mode and order', () => {
  const bru = (name: string, seq: number, extra = '') => `meta {
  name: ${name}
  type: http
  seq: ${seq}
}

post {
  url: https://a.test
  body: xml
  auth: none
}

body:json {
  {"stale": true}
}

body:xml {
  <a/>
}
${extra}`;

  it('imports the selected body, not the first one present', async () => {
    const xml = await importBrunoCollection({ kind: 'single', content: bru('A', 1) });
    expect(requestIn(xml.collection.items[0]).body).toEqual({ type: 'xml', raw: '<a/>' });
    const none = await importBrunoCollection({
      kind: 'single',
      content: bru('A', 1).replace('body: xml', 'body: none'),
    });
    expect(requestIn(none.collection.items[0]).body.type).toBe('none');
    // Picked but never typed into: the leftovers of the other modes stay out.
    for (const [mode, body] of [
      ['text', { type: 'text', raw: '' }],
      ['formUrlEncoded', { type: 'none' }],
    ] as const) {
      const { collection } = await importBrunoCollection({
        kind: 'single',
        content: bru('A', 1).replace('body: xml', `body: ${mode}`),
      });
      expect(requestIn(collection.items[0]).body).toEqual(body);
    }
  });

  it('orders requests and folders by seq', async () => {
    const folder = (name: string, seq: number) => `meta {\n  name: ${name}\n  seq: ${seq}\n}\n`;
    const { collection } = await importBrunoCollection({
      kind: 'directory',
      entries: [
        { relativePath: 'bruno.json', content: '{"name":"C"}' },
        { relativePath: 'a/folder.bru', content: folder('Later', 2) },
        { relativePath: 'a/x.bru', content: bru('X', 1) },
        { relativePath: 'b/folder.bru', content: folder('Sooner', 1) },
        { relativePath: 'b/x.bru', content: bru('X', 1) },
        { relativePath: 'alpha.bru', content: bru('Alpha', 10) },
        { relativePath: 'beta.bru', content: bru('Beta', 2) },
      ],
    });
    expect(names(collection.items)).toEqual(['Sooner', 'Later', 'Beta', 'Alpha']);
  });
});

describe('Insomnia structure', () => {
  const v4 = {
    _type: 'export',
    __export_format: 4,
    resources: [
      { _id: 'w', _type: 'workspace', name: 'W' },
      {
        _id: 'r1',
        _type: 'request',
        parentId: 'w',
        name: 'Last',
        method: 'GET',
        url: 'https://a.test/users/:id/:tab',
        pathParameters: [
          { name: 'id', value: '{{ _.userId }}' },
          { name: 'tab', value: '' },
        ],
        body: {},
        metaSortKey: 30,
      },
      {
        _id: 'f',
        _type: 'request_group',
        parentId: 'w',
        name: 'Middle',
        environment: { userId: 7, api: { host: 'a.test' } },
        metaSortKey: 20,
      },
      {
        _id: 'r2',
        _type: 'request',
        parentId: 'w',
        name: 'First',
        method: 'POST',
        url: 'https://a.test',
        body: { mimeType: 'application/octet-stream', fileName: '/x' },
        metaSortKey: 10,
      },
    ],
  };

  it('keeps sidebar order, folder variables, path parameters and empty bodies', () => {
    const { collection, warnings } = importInsomniaCollection(v4);
    expect(names(collection.items)).toEqual(['First', 'Middle', 'Last']);
    expect(collection.items[1]?.variables?.map((v) => [v.key, v.value])).toEqual([
      ['userId', '7'],
      ['api.host', 'a.test'],
    ]);
    expect(requestIn(collection.items[0]).body).toEqual({ type: 'binary' });
    const last = requestIn(collection.items[2]);
    expect(last.url).toBe('https://a.test/users/:id/:tab');
    expect(last.pathVariables?.map((v) => [v.key, v.value])).toEqual([
      ['id', '{{userId}}'],
      ['tab', ''],
    ]);
    expect(last.body).toEqual({ type: 'none' });
    expect(warnings).toEqual([{ kind: 'unresolved-file', option: 'First', path: '/x' }]);
  });

  it('orders v5 children by meta.sortKey', () => {
    const { collection } = importInsomniaCollection({
      type: 'collection.insomnia.rest/5.0',
      name: 'V5',
      collection: [
        { name: 'B', url: 'https://a.test', method: 'GET', meta: { sortKey: 2 } },
        { name: 'A', url: 'https://a.test', method: 'GET', meta: { sortKey: 1 } },
      ],
    });
    expect(names(collection.items)).toEqual(['A', 'B']);
  });
});

describe('.http request lines and files', () => {
  it('reads a line with only a URL as GET', () => {
    const { collection } = importHttpFile(
      'https://a.test/one?x=1\n\n###\n{{host}}/two HTTP/1.1\n\n###\nlocalhost:3000/three\n'
    );
    expect(collection.items.map((i) => [requestIn(i).method, requestIn(i).url])).toEqual([
      ['GET', 'https://a.test/one'],
      ['GET', '{{host}}/two'],
      ['GET', 'localhost:3000/three'],
    ]);
  });

  it('reports a block it cannot read, and stays quiet about empty ones', () => {
    const { collection, warnings } = importHttpFile(
      '### Notes\nnothing to send here\n\n###\n# only a comment\n'
    );
    expect(collection.items).toHaveLength(0);
    expect(warnings).toEqual([
      expect.objectContaining({ construct: 'request-line', requestName: 'Notes' }),
    ]);
  });

  it('never sends a file reference as the body', () => {
    const { collection, warnings } = importHttpFile(
      'POST https://a.test\nContent-Type: application/json\n\n< ./body.json\n\n<> ./saved.json\n'
    );
    expect(requestIn(collection.items[0]).body).toEqual({ type: 'none' });
    expect(warnings).toEqual([expect.objectContaining({ path: './body.json' })]);
  });

  it('drops response links after the body, not lines that look like one inside it', () => {
    const { collection } = importHttpFile(
      'POST https://a.test\nContent-Type: text/plain\n\nhi\n>> nested\nend\n>> a quote\n\n>> ./my out.txt\n<> saved.200.json\n'
    );
    expect(requestIn(collection.items[0]).body.raw).toBe('hi\n>> nested\nend\n>> a quote');
  });
});

describe('HAR urlencoded bodies', () => {
  it('reads what was sent rather than params that were left encoded or empty', () => {
    const bodyOf = (params: unknown[]) =>
      parseHarImport(
        JSON.stringify({
          log: {
            version: '1.2',
            entries: [
              {
                request: {
                  method: 'POST',
                  url: 'https://a.test/form',
                  headers: [],
                  postData: {
                    mimeType: 'application/x-www-form-urlencoded',
                    text: 'email=a%40b.test&api_key=form-secret',
                    params,
                  },
                },
              },
            ],
          },
        })
      ).groups[0]?.entries[0]?.request.body.formData;
    for (const params of [[], [{ name: 'email', value: 'a%40b.test' }]]) {
      const fields = bodyOf(params);
      expect(fields?.map((f) => f.key)).toEqual(['email', 'api_key']);
      expect(fields?.[0]?.value).toBe('a@b.test');
      expect(fields?.[1]?.value).not.toContain('form-secret');
    }
  });
});
