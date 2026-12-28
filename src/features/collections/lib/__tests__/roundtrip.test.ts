import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem, HttpRequest } from '@/types';
import { exportToHAR, exportToInsomnia, exportToPostmanV21 } from '../exporters';
import { importInsomniaCollection } from '../importers/insomnia';
import { importPostmanWithReport } from '../importers/postman';
import { validateImportedCollection } from '../importers/validateImported';

/**
 * Export → re-import regression net. The importers and exporters are
 * maintained independently; these tests catch silent drift (dropped auth,
 * lost folder nesting, script mangling) that unit tests on either side miss.
 * Equality is on salient fields — ids are regenerated on import by design.
 */

const httpRequest = (name: string, overrides: Partial<HttpRequest> = {}): HttpRequest => ({
  id: `id-${name}`,
  name,
  type: 'http',
  method: 'POST',
  url: 'https://api.example.com/things',
  headers: [{ id: 'h1', key: 'X-Trace', value: '1', enabled: true }],
  params: [{ id: 'p1', key: 'page', value: '2', enabled: true }],
  body: { type: 'json', raw: '{"a":1}' },
  auth: { type: 'none' },
  ...overrides,
});

const fixture: Collection = {
  id: 'col-1',
  name: 'Round Trip',
  description: 'fixture',
  auth: { type: 'bearer', bearer: { token: 'col-token' } },
  preRequestScript: 'rs.variables.set("from", "collection");',
  testScript: 'rs.test("ok", function() {});',
  variables: [
    {
      id: 'v1',
      key: 'baseUrl',
      value: 'https://api.example.com',
      enabled: false,
      description: 'API root',
    },
  ],
  items: [
    {
      id: 'f1',
      name: 'Folder A',
      type: 'folder',
      auth: { type: 'basic', basic: { username: 'bob', password: 'pw' } },
      preRequestScript: 'rs.variables.set("from", "folder");',
      items: [
        {
          id: 'i1',
          name: 'Create thing',
          type: 'request',
          request: httpRequest('Create thing', {
            preRequestScript: 'rs.variables.set("x", "1");',
            testScript: 'rs.test("created", function() {});',
          }),
        },
      ],
    },
    {
      id: 'i2',
      name: 'List things',
      type: 'request',
      request: httpRequest('List things', {
        method: 'GET',
        body: { type: 'none' },
        auth: { type: 'api-key', apiKey: { key: 'X-Key', value: 'k-123', in: 'header' } },
      }),
    },
  ],
};

function findRequest(items: CollectionItem[], name: string): HttpRequest | undefined {
  for (const item of items) {
    if (item.type === 'request' && item.name === name) return item.request as HttpRequest;
    if (item.items) {
      const found = findRequest(item.items, name);
      if (found) return found;
    }
  }
  return undefined;
}

describe('Postman export → import round trip', () => {
  it('preserves structure, auth at every level, bodies, and scripts', async () => {
    const exported = exportToPostmanV21(fixture).collection;
    const reimported = importPostmanWithReport(exported).collection;

    expect(validateImportedCollection(reimported)).toEqual({ ok: true });
    expect(reimported.name).toBe('Round Trip');
    expect(reimported.auth?.type).toBe('bearer');
    expect(reimported.auth?.bearer?.token).toBe('col-token');

    // Folder structure + folder auth survive.
    const folder = reimported.items.find((i) => i.type === 'folder');
    expect(folder?.name).toBe('Folder A');
    expect(folder?.auth?.type).toBe('basic');
    expect(folder?.auth?.basic).toEqual({ username: 'bob', password: 'pw' });

    // Nested request: method, url, headers, params, JSON body.
    const create = findRequest(reimported.items, 'Create thing');
    expect(create?.method).toBe('POST');
    expect(create?.url).toContain('https://api.example.com/things');
    expect(create?.headers.map((h) => [h.key, h.value])).toEqual([['X-Trace', '1']]);
    expect(create?.params.map((p) => [p.key, p.value])).toEqual([['page', '2']]);
    expect(create?.body).toEqual({ type: 'json', raw: '{"a":1}' });

    // Scripts round-trip through the rs.* ⇄ pm.* migration.
    expect(create?.preRequestScript).toContain('rs.variables.set("x", "1")');
    expect(create?.testScript).toContain('rs.test("created"');
    expect(reimported.preRequestScript).toContain('rs.variables.set("from", "collection")');
    expect(folder?.preRequestScript).toContain('rs.variables.set("from", "folder")');
    expect(reimported.variables).toEqual([
      expect.objectContaining({
        key: 'baseUrl',
        value: 'https://api.example.com',
        enabled: false,
        description: 'API root',
      }),
    ]);

    // Request-level auth survives.
    const list = findRequest(reimported.items, 'List things');
    expect(list?.auth.type).toBe('api-key');
    expect(list?.auth.apiKey).toEqual({ key: 'X-Key', value: 'k-123', in: 'header' });
  });
});

describe('extension HTTP methods round-trip (#857)', () => {
  const withMethod = (method: string): Collection => ({
    id: 'col-m',
    name: 'Methods',
    items: [
      { id: 'm1', name: 'Custom', type: 'request', request: httpRequest('Custom', { method }) },
    ],
  });

  // The Postman SDK upper-cases every method on parse, so Postman (unlike
  // OpenCollection) cannot carry a mixed-case extension token.
  it.each(['PROPFIND', 'QUERY', 'PURGE'])('Postman preserves %s verbatim', async (method) => {
    const reimported = importPostmanWithReport(
      exportToPostmanV21(withMethod(method)).collection
    ).collection;
    expect(validateImportedCollection(reimported)).toEqual({ ok: true });
    expect(findRequest(reimported.items, 'Custom')?.method).toBe(method);
  });

  it('Insomnia preserves PROPFIND verbatim', () => {
    const { collection } = importInsomniaCollection(exportToInsomnia(withMethod('PROPFIND')));
    expect(findRequest(collection.items, 'Custom')?.method).toBe('PROPFIND');
  });
});

describe('Insomnia export → import round trip', () => {
  it('preserves structure, request auth, headers, params, and bodies', () => {
    const exported = exportToInsomnia(fixture);
    const { collection: reimported, warnings } = importInsomniaCollection(exported);

    expect(validateImportedCollection(reimported)).toEqual({ ok: true });
    expect(warnings).toEqual([]);
    expect(reimported.name).toBe('Round Trip');

    const folder = reimported.items.find((i) => i.type === 'folder');
    expect(folder?.name).toBe('Folder A');

    const create = findRequest(reimported.items, 'Create thing');
    expect(create?.method).toBe('POST');
    expect(create?.url).toBe('https://api.example.com/things');
    expect(create?.headers.map((h) => [h.key, h.value])).toEqual([['X-Trace', '1']]);
    expect(create?.params.map((p) => [p.key, p.value])).toEqual([['page', '2']]);
    expect(create?.body.type).toBe('json');
    expect(create?.body.raw).toBe('{"a":1}');

    const list = findRequest(reimported.items, 'List things');
    expect(list?.auth.type).toBe('api-key');
    expect(list?.auth.apiKey?.key).toBe('X-Key');
    expect(list?.auth.apiKey?.value).toBe('k-123');
  });
});

describe('query rows whose text would re-parse', () => {
  const collection: Collection = {
    id: 'q',
    name: 'Q',
    items: [
      {
        id: 'q1',
        name: 'Search',
        type: 'request',
        request: httpRequest('Search', {
          method: 'GET',
          url: 'https://a.test/p#top',
          params: [
            { id: 'p1', key: 'q', value: 'a=b&c#d', enabled: true },
            { id: 'p2', key: 'k=1', value: '{{v}}', enabled: true },
            { id: 'p3', key: 'sig', value: 'abc=', enabled: true },
          ],
          body: { type: 'none' },
        }),
      },
    ],
  };
  const pairs = [
    ['q', 'a=b&c#d'],
    ['k=1', '{{v}}'],
    ['sig', 'abc='],
  ];

  it('keeps each row whole in the Postman v2.1 URL', async () => {
    const back = importPostmanWithReport(exportToPostmanV21(collection).collection).collection;
    const request = findRequest(back.items, 'Search');
    expect(request?.url).toBe('https://a.test/p#top');
    // The escapes stay as text: they are what Restura sends for these rows.
    expect(request?.params.map((p) => [p.key, p.value])).toEqual([
      ['q', 'a=b%26c%23d'],
      ['k%3D1', '{{v}}'],
      ['sig', 'abc='],
    ]);
  });

  it('leaves escapes and raw text alone when URL encoding is off', async () => {
    const typed = structuredClone(collection);
    const request = findRequest(typed.items, 'Search');
    if (!request) throw new Error('no request');
    request.settings = { encodeUrlAutomatically: false } as NonNullable<HttpRequest['settings']>;
    request.params = [{ id: 'p', key: 'q', value: 'a%26b%23c', enabled: true }];
    const exported = exportToPostmanV21(typed).collection;
    const back = findRequest(importPostmanWithReport(exported).collection.items, 'Search');
    expect(back?.params.map((p) => p.value)).toEqual(['a%26b%23c']);
    request.params = [{ id: 'p', key: 'q', value: 'a&b', enabled: true }];
    expect(JSON.stringify(exportToPostmanV21(typed).collection)).toContain('q=a&b#top');
  });

  it('puts the HAR query before the fragment', () => {
    const har = exportToHAR(collection) as { log: { entries: { request: { url: string } }[] } };
    const url = new URL(har.log.entries[0]?.request.url ?? '');
    expect(url.hash).toBe('#top');
    expect([...url.searchParams]).toEqual(pairs);
  });
});

it('keeps row descriptions through Insomnia', () => {
  const described = [{ id: 'd', key: 'A', value: '1', enabled: true, description: 'why' }];
  const back = importInsomniaCollection(
    exportToInsomnia({
      id: 'd',
      name: 'D',
      items: [
        {
          id: 'd1',
          name: 'Described',
          type: 'request',
          request: httpRequest('Described', {
            headers: described,
            params: described,
            body: { type: 'form-data', formData: described.map((d) => ({ ...d, type: 'text' })) },
          }),
        },
      ],
    })
  );
  const request = findRequest(back.collection.items, 'Described');
  expect(
    [request?.headers, request?.params, request?.body.formData].map((r) => r?.[0]?.description)
  ).toEqual(['why', 'why', 'why']);
});
