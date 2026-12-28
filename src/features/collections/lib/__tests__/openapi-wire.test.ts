import { describe, expect, it } from 'vitest';
import { LosslessNumber } from '@/lib/shared/losslessJson';
import type { CollectionItem, HttpRequest } from '@/types';
import { importOpenAPICollection } from '../importers/openapi';
import {
  generateExampleFromSchema,
  generateFormDataFromSchema,
} from '../importers/openapiExamples';
import { parseImportFileContent, parseImportPastedContent } from '../importers/safeText';

const doc = (paths: object, extra: object = {}) => ({
  openapi: '3.0.0',
  info: { title: 'T', version: '1' },
  servers: [{ url: 'https://api.test/v1' }],
  paths,
  ...extra,
});
const load = async (data: unknown, sourceUrl?: string) => {
  const collection = await importOpenAPICollection(data, [], sourceUrl ? { sourceUrl } : {});
  const flat = (items: CollectionItem[]): CollectionItem[] =>
    items.flatMap((i) => [i, ...flat(i.items ?? [])]);
  return {
    variables: Object.fromEntries((collection.variables ?? []).map((v) => [v.key, v.value])),
    requests: flat(collection.items).flatMap((i) => (i.request ? [i.request as HttpRequest] : [])),
  };
};
const one = async (operation: object, path = '/x') => {
  const { requests, variables } = await load(doc({ [path]: { post: operation } }));
  const [request] = requests;
  if (!request) throw new Error('no request');
  return { request, variables };
};
const contentType = (request: HttpRequest) =>
  request.headers.find((h) => h.key === 'Content-Type')?.value;

describe('OpenAPI schemas that refer to each other', () => {
  /** `count` entities, each with `relations` references to others. */
  const graph = (count: number, relations: number) => {
    const schemas: Record<string, object> = {};
    for (let i = 0; i < count; i++) {
      const properties: Record<string, object> = { id: { type: 'integer' } };
      for (let r = 1; r <= relations; r++) {
        const $ref = `#/components/schemas/E${(i + r * 7) % count}`;
        properties[`r${r}`] = r % 2 ? { $ref } : { type: 'array', items: { $ref } };
      }
      schemas[`E${i}`] = { type: 'object', properties };
    }
    return schemas;
  };

  it('imports them with a short example per body', async () => {
    const schemas = graph(30, 3);
    const paths = Object.fromEntries(
      Object.keys(schemas).map((name) => [
        `/${name}`,
        {
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { $ref: `#/components/schemas/${name}` } },
              },
            },
          },
        },
      ])
    );
    const { requests } = await load(doc(paths, { components: { schemas } }));
    expect(requests).toHaveLength(30);
    for (const { body } of requests) {
      expect(body.raw?.length).toBeLessThan(20_000);
      expect(JSON.parse(body.raw ?? '')).toMatchObject({ id: 0, r1: { r1: { id: 0 } }, r2: [{}] });
    }
  });

  it('keeps a wide flat schema and a deep narrow one whole', () => {
    const wide = Object.fromEntries(
      Array.from({ length: 300 }, (_, i) => [`p${i}`, { type: 'string' }])
    );
    expect(Object.keys(generateExampleFromSchema({ properties: wide }) as object)).toHaveLength(
      300
    );
    const deep = Array.from({ length: 12 }).reduce<object>(
      (properties) => ({ type: 'object', properties: { next: properties } }),
      { type: 'string' }
    );
    expect(JSON.stringify(generateExampleFromSchema(deep))).toContain('"string"');
  });

  it('counts a shared allOf part of a form once', () => {
    let schema: object = { properties: { a: { type: 'string' } } };
    for (let i = 0; i < 30; i++) schema = { allOf: [schema, schema] };
    expect(generateFormDataFromSchema(schema).map((row) => row.key)).toEqual(['a']);
  });
});

describe('OpenAPI servers of a path or an operation', () => {
  const paths = {
    '/a': { get: {} },
    '/b': {
      servers: [{ url: 'https://files.test/{v}/', variables: { v: { default: 'v3' } } }],
      get: {},
      post: { servers: [{ url: '/beta' }] },
      put: { servers: [{ url: 'https://api.test/v1' }] },
    },
    '/c': { get: { servers: [{ url: 'https://files.test/v3' }], tags: ['t'] } },
  };

  it('gives each different server a variable', async () => {
    const { requests, variables } = await load(doc(paths));
    expect(variables).toEqual({
      baseUrl: 'https://api.test/v1',
      baseUrl2: 'https://files.test/v3',
      baseUrl3: 'https://api.test/beta',
    });
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET {{baseUrl2}}/c',
      'GET {{baseUrl}}/a',
      'GET {{baseUrl2}}/b',
      'POST {{baseUrl3}}/b',
      'PUT {{baseUrl}}/b',
    ]);
  });

  it('resolves a relative one against the address of the spec', async () => {
    const { variables } = await load(doc(paths), 'https://docs.test/api/openapi.json');
    expect(variables.baseUrl3).toBe('https://docs.test/beta');
  });

  it('keeps the first server when an own one cannot be read', async () => {
    const { requests } = await load(
      doc({ '/a': { get: { servers: [{ url: '//[bad' }] }, put: { servers: [] } } })
    );
    expect(requests.map((r) => r.url)).toEqual(['{{baseUrl}}/a', '{{baseUrl}}/a']);
  });
});

describe('OpenAPI media types', () => {
  it.each([
    ['application/merge-patch+json; charset=utf-8', 'application/merge-patch+json', 'json'],
    ['application/vnd.api+json', 'application/vnd.api+json', 'json'],
    ['text/xml', 'text/xml', 'xml'],
    ['application/atom+xml', 'application/atom+xml', 'xml'],
    ['*/*', 'application/json', 'json'],
    ['text/plain', 'text/plain', 'text'],
  ])('sends %s as %s', async (key, header, type) => {
    const media = { examples: { first: { value: 'hi' } } };
    const { request } = await one({ requestBody: { content: { [key]: media } } });
    expect(contentType(request)).toBe(header);
    expect(request.body).toEqual({ type, raw: type === 'json' ? '"hi"' : 'hi' });
  });

  it('reads a Swagger 2 JSON type from consumes', async () => {
    const parameters = [{ in: 'body', name: 'b', schema: { example: 0 } }];
    const swagger = (consumes: string[]) => ({
      swagger: '2.0',
      info: { title: 'T', version: '1' },
      host: 'h.test',
      paths: { '/x': { patch: { consumes, parameters } } },
    });
    const typeFor = async (...consumes: string[]) => {
      const { requests } = await load(swagger(consumes));
      return requests[0] && contentType(requests[0]);
    };
    expect(await typeFor('application/xml', 'application/json-patch+json')).toBe(
      'application/json-patch+json'
    );
    expect(await typeFor('application/xml')).toBe('application/json');
  });

  it('leaves readOnly properties out of a request, not out of a response', async () => {
    const schema = {
      type: 'object',
      properties: { id: { type: 'integer', readOnly: true }, name: { type: 'string' } },
    };
    const { request } = await one({ requestBody: { content: { 'application/json': { schema } } } });
    expect(JSON.parse(request.body.raw ?? '')).toEqual({ name: 'string' });
    expect(generateExampleFromSchema(schema)).toEqual({ id: 0, name: 'string' });
  });
});

describe('OpenAPI parameter styles', () => {
  const query = async (param: object) => {
    const { request } = await one({ parameters: [{ name: 'f', in: 'query', ...param }] });
    return request.params.map((p) => `${p.key}=${p.value}`);
  };
  const object = { from: 'a', to: { y: 1 }, tags: ['x', 'y'] };

  it('writes objects as the style says', async () => {
    const schema = { type: 'object' };
    expect(await query({ schema, style: 'deepObject', example: object })).toEqual([
      'f[from]=a',
      'f[to][y]=1',
      'f[tags][]=x',
      'f[tags][]=y',
    ]);
    expect(await query({ schema, example: { a: 1, b: 2 } })).toEqual(['a=1', 'b=2']);
    expect(await query({ schema, explode: false, example: { a: 1, b: 2 } })).toEqual(['f=a,1,b,2']);
    expect(await query({ example: { a: 1 }, content: { 'application/json': {} } })).toEqual([
      'f={"a":1}',
    ]);
  });

  it('names the properties of a deepObject without an example', async () => {
    const properties = { gte: { type: 'string', example: '2024' }, lt: { type: 'string' } };
    expect(await query({ style: 'deepObject', schema: { properties } })).toEqual([
      'f[gte]=2024',
      'f[lt]=',
    ]);
    expect(await query({ style: 'deepObject', schema: {} })).toEqual(['f=']);
  });

  it('joins lists with the character of their style', async () => {
    const list = (extra: object) => query({ schema: {}, example: ['a', 'b'], ...extra });
    expect(await list({ style: 'pipeDelimited' })).toEqual(['f=a|b']);
    expect(await list({ style: 'spaceDelimited', explode: false })).toEqual(['f=a b']);
    expect(await list({ style: 'pipeDelimited', explode: true })).toEqual(['f=a', 'f=b']);
    expect(await list({ schema: undefined, collectionFormat: 'pipes' })).toEqual(['f=a|b']);
    expect(await list({ schema: undefined })).toEqual(['f=a,b']);
  });

  it('falls back to what an enum allows', async () => {
    expect(await query({ schema: { enum: ['open', 'shut'] } })).toEqual(['f=open']);
    expect(await query({ type: 'string', enum: ['open'] })).toEqual(['f=open']);
    expect(await query({ type: 'array', items: { enum: ['x'] } })).toEqual(['f=x']);
    expect(await query({ schema: { type: 'array', items: { default: 'y' } } })).toEqual(['f=y']);
  });

  it('escapes a path value that would leave its segment', async () => {
    const path = async (example: string) =>
      (await one({ parameters: [{ name: 'id', in: 'path', example }] }, '/i/{id}')).variables.id;
    expect(await path('a/b c')).toBe('a%2Fb%20c');
    expect(await path('a b')).toBe('a b');
  });
});

describe('numbers a double would round', () => {
  const spec = `{"openapi":"3.0.0","info":{"title":"T","version":"1"},"paths":{"/i/{id}":{"post":{
    "parameters":[{"name":"id","in":"path","schema":{"type":"integer","maximum":9223372036854775807},"example":9007199254740993},
      {"name":"n","in":"query","schema":{"minimum":-9223372036854775808},"example":[9007199254740993,1]}],
    "requestBody":{"content":{"application/json":{"schema":{"properties":{
      "a":{"type":"integer","example":12345678901234567890},"b":{"type":"integer","minimum":9007199254740993},"c":{"example":1.5}}}}}}}}}}`;

  it.each([
    ['JSON', () => parseImportFileContent(spec, 'a.json', 'openapi')],
    ['YAML', () => parseImportFileContent(spec, 'a.yaml', 'openapi')],
    ['pasted text', () => parseImportPastedContent(spec, 'openapi')],
  ])('keeps them from %s', async (_name, parse) => {
    const { requests, variables } = await load(parse());
    expect(variables.id).toBe('9007199254740993');
    expect(requests[0]?.params.map((p) => p.value)).toEqual(['9007199254740993', '1']);
    expect(requests[0]?.body.raw).toBe(
      '{\n  "a": 12345678901234567890,\n  "b": 9007199254740993,\n  "c": 1.5\n}'
    );
  });

  it('reads every other YAML integer, and other formats, as before', () => {
    const yaml = 'a: 0x7fffffffffffffff\nb: 007\nc: -12345678901234567890\nd: 5';
    const parsed = parseImportFileContent(yaml, 'a.yml', 'openapi') as Record<string, unknown>;
    expect([parsed.a, parsed.b, parsed.d]).toEqual([2 ** 63, 7, 5]);
    expect(parsed.c).toBeInstanceOf(LosslessNumber);
    expect(parseImportFileContent('{"a":12345678901234567890}', 'a.json', 'postman')).toEqual({
      a: 12345678901234567000,
    });
    expect(parseImportFileContent('a: 12345678901234567890', 'a.yaml')).toEqual({
      a: 12345678901234567000,
    });
  });
});
