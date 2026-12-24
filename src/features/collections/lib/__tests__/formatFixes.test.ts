import { importPostmanCollection } from '@shared/collections/postman';
import { describe, expect, it } from 'vitest';
import { generateGo } from '@/lib/shared/codeGenerators/go';
import type { Collection, CollectionItem, HttpRequest } from '@/types';
import { authToBruno } from '../brunoAuthExport';
import {
  importBrunoCollection,
  importHoppscotchCollection,
  importInsomniaCollection,
  importOpenAPICollection,
  parseHarImport,
} from '../importers';
import { exportCollectionAsHar, exportCollectionAsOpenApi } from '../specExports';

const request = (name: string, over: Partial<HttpRequest> = {}): CollectionItem => ({
  id: name,
  name,
  type: 'request',
  request: {
    id: name,
    name,
    type: 'http',
    method: 'GET',
    url: `https://api.test/${name}`,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...over,
  },
});
const row = (key: string, value: string) => ({ id: key, key, value, enabled: true });

interface HarEntry {
  startedDateTime: string;
  request: { url: string; queryString: object[]; postData?: object };
}

describe('HAR export', () => {
  const collection: Collection = {
    id: 'c',
    name: 'Shop',
    variables: [
      row('base', '{{host}}/v1'),
      row('host', 'https://api.test'),
      { ...row('pin', 'hush'), secret: true },
      { ...row('mine', 'local-only'), private: true },
    ],
    items: [
      {
        id: 'f',
        name: 'Users',
        type: 'folder',
        variables: [row('team', 'blue team')],
        items: [
          request('Get user', {
            url: '{{base}}/users/:id',
            pathVariables: [row('id', '42')],
            params: [row('q', 'a%20b c'), row('team', '{{team}}')],
            headers: [row('X-Pin', '{{pin}}'), row('X-Mine', '{{mine}}')],
            body: { type: 'json', raw: '{"team":"{{team}}"}' },
          }),
        ],
      },
    ],
  };
  const { data, warnings } = exportCollectionAsHar(collection);
  const entry = (data as { log: { entries: HarEntry[] } }).log.entries[0]!;

  it('writes the request as it is sent: variables, path variables and query', () => {
    expect(entry.request.url).toBe('https://api.test/v1/users/42?q=a%20b%20c&team=blue%20team');
    expect(entry.request.queryString).toEqual([
      { name: 'q', value: 'a b c' },
      { name: 'team', value: 'blue team' },
    ]);
    expect(entry.request.postData).toEqual({
      mimeType: 'application/json',
      text: '{"team":"blue team"}',
    });
    expect(Number.isFinite(Date.parse(entry.startedDateTime))).toBe(true);
  });

  it('keeps secret and local variables out, and says so', () => {
    expect(JSON.stringify(data)).not.toMatch(/hush|local-only/);
    expect(warnings).toEqual([expect.stringMatching(/left \{\{pin\}\}, \{\{mine\}\} as written/)]);
  });

  it('can be imported again', () => {
    const preview = parseHarImport(JSON.stringify(data));
    expect(preview.warnings).toEqual([]);
    expect(preview.groups[0]?.entries[0]?.url).toContain('https://api.test/v1/users/42');
  });
});

describe('scripts of other clients', () => {
  const detail = (warnings: ReadonlyArray<object>) =>
    warnings
      .filter((w) => (w as { construct?: string }).construct === 'foreign-script-api')
      .map((w) => [
        (w as { requestName: string }).requestName,
        (w as { detail: string }).detail.replace(/, which.*/, ''),
      ]);

  it('names the Bruno requests whose scripts need rewriting', async () => {
    const bru = (name: string, script: string) =>
      `meta {\n  name: ${name}\n  type: http\n  seq: 1\n}\n\nget {\n  url: https://a.test\n  body: none\n  auth: none\n}\n\nscript:post-response {\n  ${script}\n}\n`;
    const { warnings } = await importBrunoCollection({
      kind: 'directory',
      entries: [
        {
          relativePath: 'bruno.json',
          content: JSON.stringify({ version: '1', name: 'B', type: 'collection' }),
        },
        {
          relativePath: 'Login.bru',
          content: bru('Login', 'bru.setVar("t", res.body.token);'),
        },
        {
          relativePath: 'Plain.bru',
          content: bru('Plain', 'const res = 1; console.log("bru.x", res); // bru.y'),
        },
      ],
    });
    expect(detail(warnings)).toEqual([['Login', "Script uses Bruno's bru, res"]]);
  });

  it('names Insomnia and Hoppscotch ones, but not pm.* scripts', () => {
    const insomnia = importInsomniaCollection({
      _type: 'export',
      __export_format: 4,
      resources: [
        { _id: 'wrk', _type: 'workspace', name: 'I' },
        {
          _id: 'r1',
          _type: 'request',
          parentId: 'wrk',
          name: 'Ins',
          method: 'GET',
          url: 'https://a.test',
          afterResponseScript: 'insomnia.test("ok", () => {});',
        },
      ],
    });
    expect(detail(insomnia.warnings)).toEqual([['Ins', "Script uses Insomnia's insomnia"]]);

    const hopp = (name: string, testScript: string) => ({
      v: '1',
      name,
      method: 'GET',
      endpoint: 'https://a.test',
      params: [],
      headers: [],
      preRequestScript: '',
      testScript,
      auth: { authType: 'none', authActive: true },
      body: { contentType: null, body: null },
    });
    const { warnings } = importHoppscotchCollection({
      v: 1,
      name: 'H',
      folders: [],
      requests: [hopp('Old', 'pw.test("x", () => {})'), hopp('New', 'pm.test("x", () => {})')],
    });
    expect(detail(warnings)).toEqual([['Old', "Script uses Hoppscotch's pw"]]);
  });
});

it('Hoppscotch: reads a urlencoded body stored as bulk-edit text', () => {
  const { collection } = importHoppscotchCollection({
    v: 1,
    name: 'H',
    folders: [],
    requests: [
      {
        v: '1',
        name: 'Form',
        method: 'POST',
        endpoint: 'https://a.test',
        params: [],
        headers: [],
        preRequestScript: '',
        testScript: '',
        auth: { authType: 'none', authActive: true },
        body: {
          contentType: 'application/x-www-form-urlencoded',
          body: 'a: 1\nurl: http://x.test/y\n# off: 2\n"k:ey": " padded "\n',
        },
      },
    ],
  });
  const { body } = collection.items[0]?.request as HttpRequest;
  expect(body.type).toBe('x-www-form-urlencoded');
  expect(body.formData?.map((f) => [f.key, f.value, f.enabled])).toEqual([
    ['a', '1', true],
    ['url', 'http://x.test/y', true],
    ['off', '2', false],
    ['k:ey', ' padded ', true],
  ]);
});

describe('OpenAPI', () => {
  it('import: repeats an exploded array parameter and prefers its own example', async () => {
    const { items } = await importOpenAPICollection({
      openapi: '3.0.0',
      info: { title: 'T', version: '1' },
      servers: [{ url: 'https://a.test' }],
      paths: {
        '/x': {
          get: {
            summary: 'x',
            responses: {},
            parameters: [
              { name: 'tag', in: 'query', example: ['a', 'b'], schema: { type: 'array' } },
              {
                name: 'id',
                in: 'query',
                explode: false,
                example: [1, 2],
                schema: { type: 'array' },
              },
              {
                name: 'q',
                in: 'query',
                example: 'own',
                schema: { type: 'string', example: 'schema' },
              },
            ],
          },
        },
      },
    });
    expect((items[0]?.request as HttpRequest).params.map((p) => [p.key, p.value])).toEqual([
      ['tag', 'a'],
      ['tag', 'b'],
      ['id', '1,2'],
      ['q', 'own'],
    ]);
  });

  it('export: gives requests of the same name different operation ids', () => {
    const same = (path: string) => request('List', { url: `https://a.test/${path}` });
    const { data } = exportCollectionAsOpenApi({
      id: 'c',
      name: 'C',
      items: [same('a'), same('b'), same('c')],
    });
    const paths = (data as { paths: Record<string, { get: { operationId: string } }> }).paths;
    expect(Object.values(paths).map((p) => p.get.operationId)).toEqual([
      'List',
      'List_2',
      'List_3',
    ]);
  });
});

it('Bruno export: keeps a pasted OAuth 2.0 token that has no grant type', () => {
  expect(authToBruno({ type: 'oauth2', oauth2: { accessToken: 'tok' } } as never, true)).toEqual({
    blocks: { bearer: { token: 'tok' } },
    discriminator: 'bearer',
  });
});

it('Postman import: sends a raw HTML body as text/html, unless the request says otherwise', () => {
  const post = (name: string, header: object[] = []) => ({
    name,
    request: {
      method: 'POST',
      url: 'https://a.test',
      header,
      body: { mode: 'raw', raw: '<p>', options: { raw: { language: 'html' } } },
    },
  });
  const { collection } = importPostmanCollection({
    info: {
      name: 'C',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: [post('Plain'), post('Own', [{ key: 'content-type', value: 'text/x' }])],
  });
  const types = collection.items.map((item) =>
    (item.request as HttpRequest).headers.map((h) => h.value)
  );
  expect(types).toEqual([['text/html'], ['text/x']]);
});

it('Go snippet: percent-encodes what net/http would reject', () => {
  const go = (resolvedUrl: string) =>
    generateGo({
      request: request('x').request as HttpRequest,
      resolvedUrl,
      resolvedHeaders: {},
      resolvedParams: {},
    });
  expect(go('https://a.test/s?q=a b&n=ü')).toContain('"https://a.test/s?q=a%20b&n=%C3%BC"');
  expect(go('{{base}}/s?q={{term}}')).toContain('"{{base}}/s?q={{term}}"');
});
