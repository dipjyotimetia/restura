import { describe, expect, it } from 'vitest';
import { requestOf } from '../../tests/helpers/requestOf';
import type { Collection, GrpcRequest, HttpRequest } from '../types';
import { internalToOC } from './from-internal';
import { httpRequestSchema, openCollectionSchema } from './schemas';
import { parseOpenCollectionYAML } from './serializer';
import { getAndResetUnrecognizedBodyCount, ocToInternal } from './to-internal';

/**
 * Documents written the way the vendored OpenCollection v1.0.0 schema (and so
 * Bruno) writes them, not the way Restura's own exports do.
 */
function importDocument(doc: Record<string, unknown>): Collection {
  return ocToInternal(
    openCollectionSchema.parse({ opencollection: '1.0.0', info: { name: 'Spec' }, ...doc })
  );
}

function importHttp(http: Record<string, unknown>): HttpRequest {
  const collection = importDocument({
    items: [
      {
        info: { type: 'http', name: 'R' },
        http: { method: 'POST', url: 'https://api.example.test/u', ...http },
      },
    ],
  });
  return requestOf(collection.items[0]) as HttpRequest;
}

describe('spec-shaped OpenCollection documents', () => {
  it.each([
    ['json', 'json', '{"a":1}'],
    ['xml', 'xml', '<a/>'],
    ['text', 'text', 'hi'],
    ['sparql', 'text', 'SELECT * {}'],
  ])('imports a %s body', (type, expected, data) => {
    expect(importHttp({ body: { type, data } }).body).toEqual({ type: expected, raw: data });
  });

  it('imports url-encoded rows and keeps disabled ones off', () => {
    const { body } = importHttp({
      body: {
        type: 'form-urlencoded',
        data: [
          { name: 'a', value: '1', description: 'first' },
          { name: 'b', value: '2', disabled: true },
        ],
      },
    });
    expect(body.type).toBe('x-www-form-urlencoded');
    expect(body.formData).toMatchObject([
      { key: 'a', value: '1', enabled: true, description: 'first' },
      { key: 'b', value: '2', enabled: false },
    ]);
  });

  it('imports multipart rows, one per file path, without putting a path in the bytes', () => {
    getAndResetUnrecognizedBodyCount();
    const { body } = importHttp({
      body: {
        type: 'multipart-form',
        data: [
          { name: 't', type: 'text', value: 'x', contentType: 'text/csv' },
          { name: 'f', type: 'file', value: ['/tmp/one.png', 'C:\\tmp\\two.png'] },
          { name: 'g', type: 'file', value: '' },
        ],
      },
    });
    expect(body.formData).toMatchObject([
      { key: 't', type: 'text', value: 'x', contentType: 'text/csv' },
      { key: 'f', type: 'file', value: '', fileName: 'one.png' },
      { key: 'f', type: 'file', value: '', fileName: 'two.png' },
      { key: 'g', type: 'file', value: '' },
    ]);
    expect(getAndResetUnrecognizedBodyCount()).toBe(1);
  });

  it('imports a file body as binary and reports it', () => {
    getAndResetUnrecognizedBodyCount();
    const data = [{ filePath: '/tmp/a', contentType: 'image/png', selected: true }];
    expect(importHttp({ body: { type: 'file', data } }).body).toEqual({ type: 'binary' });
    expect(getAndResetUnrecognizedBodyCount()).toBe(1);
  });

  it('uses the selected body variant, or the first when none is selected', () => {
    const one = { title: '1', body: { type: 'json', data: '1' } };
    const two = { title: '2', body: { type: 'json', data: '2' } };
    expect(importHttp({ body: [one, { ...two, selected: true }] }).body.raw).toBe('2');
    expect(importHttp({ body: [one, two] }).body.raw).toBe('1');
    expect(importHttp({ body: [] }).body).toEqual({ type: 'none' });
  });

  it('reports a body it cannot read', () => {
    for (const body of [
      { type: 'json', data: 5 },
      { type: 'form-urlencoded', data: 'x' },
      { type: 'yaml', data: [] },
    ]) {
      expect(importHttp({ body }).body).toEqual({ type: 'none' });
      expect(getAndResetUnrecognizedBodyCount()).toBe(1);
    }
  });

  it('keeps `disabled` headers and params off, and out of the wire', () => {
    const request = importHttp({
      headers: [{ name: 'X-Off', value: '1', disabled: true }],
      params: [{ name: 'q', value: '1', type: 'query', disabled: true }],
    });
    expect(request.headers[0]?.enabled).toBe(false);
    expect(request.params[0]?.enabled).toBe(false);
    // Restura's own mark on a row without `=`, which a list of rows cannot say otherwise.
    const off = { name: 'wsdl', value: '', enabled: false, nameOnly: true };
    expect(importHttp({ params: [off] }).params).toMatchObject([{ key: 'wsdl', nameOnly: true }]);
  });

  it('keeps a query that Bruno writes in the URL and in the params once', () => {
    const query = {
      url: '{{h}}/u?dry=true&only=url#f',
      params: [
        { name: 'dry', value: 'true', type: 'query' },
        { name: 'id', value: '7', type: 'path' },
      ],
    };
    const http = importHttp(query);
    expect(http.url).toBe('{{h}}/u#f');
    expect(http.params).toMatchObject([
      { key: 'only', value: 'url' },
      { key: 'dry', value: 'true' },
    ]);
    expect(http.pathVariables).toMatchObject([{ key: 'id', value: '7' }]);
    const item = { info: { type: 'graphql', name: 'G' }, graphql: { ...query, query: '{ me }' } };
    const document = importDocument({ items: [item] });
    expect((requestOf(document.items[0]) as HttpRequest).url).toBe('{{h}}/u#f');
    // An unedited file is written back as it was read.
    expect(internalToOC(document).items).toEqual([item]);
  });

  it('imports requests whose auth is `inherit` or half filled in', () => {
    expect(importHttp({ auth: 'inherit' }).auth).toEqual({ type: 'none' });
    expect(importHttp({ auth: { type: 'basic', username: 'u' } }).auth).toEqual({
      type: 'basic',
      basic: { username: 'u', password: '' },
    });
  });

  it('reads a GraphQL document from `body` and its variants, with params', () => {
    const graphqlOf = (graphql: Record<string, unknown>) =>
      requestOf(
        importDocument({
          items: [{ info: { type: 'graphql', name: 'G' }, graphql: { url: 'u', ...graphql } }],
        }).items[0]
      ) as HttpRequest;
    const request = graphqlOf({
      body: { query: '{ me }', variables: '{"a":1}' },
      params: [{ name: 'tenant', value: 't', type: 'query' }],
    });
    expect(request.body).toEqual({
      type: 'graphql',
      raw: '{ me }',
      graphqlVariables: '{"a":1}',
    });
    expect(request.params).toMatchObject([{ key: 'tenant', value: 't' }]);
    expect(
      graphqlOf({ body: [{ title: 'v', selected: true, body: { query: '{ you }' } }] }).body
    ).toEqual({ type: 'graphql', raw: '{ you }' });
  });

  it('reads gRPC method types, the full method path and message variants', () => {
    const collection = importDocument({
      items: [
        {
          info: { type: 'grpc', name: 'S' },
          grpc: {
            url: 'grpc://x',
            method: '/demo.v1.Greeter/Stream',
            methodType: 'server-streaming',
            message: [
              { title: 'a', message: '{"n":1}' },
              { title: 'b', selected: true, message: '{"n":2}' },
            ],
          },
        },
      ],
    });
    expect(requestOf(collection.items[0]) as GrpcRequest).toMatchObject({
      service: 'demo.v1.Greeter',
      method: 'Stream',
      methodType: 'server-streaming',
      message: '{"n":2}',
    });
  });

  it('reads typed variable values and value variants', () => {
    const collection = importDocument({
      config: {
        environments: [
          {
            name: 'default',
            variables: [
              { name: 'port', value: { type: 'number', data: '8080' } },
              { name: 'none', value: { type: 'null', data: 'null' } },
              {
                name: 'host',
                value: [
                  { title: 'a', value: 'a.test' },
                  { title: 'b', selected: true, value: { type: 'string', data: 'b.test' } },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(collection.variables?.map((v) => [v.key, v.value])).toEqual([
      ['port', '8080'],
      ['none', ''],
      ['host', 'b.test'],
    ]);
  });

  it('treats `info.type: folder` as a folder, with or without items', () => {
    const doc = {
      items: [
        {
          info: { type: 'folder', name: 'Full' },
          items: [{ info: { type: 'http', name: 'R' }, http: { method: 'GET', url: 'u' } }],
        },
        { info: { type: 'folder', name: 'Empty' } },
      ],
    };
    const collection = importDocument(doc);
    expect(collection.items.map((item) => [item.name, item.type, item.items?.length])).toEqual([
      ['Full', 'folder', 1],
      ['Empty', 'folder', 0],
    ]);
    expect(internalToOC(collection).items).toEqual(doc.items);
  });

  it('never drops the content of an item it cannot validate', () => {
    // `method` is optional in the spec. This item used to match the folder
    // schema with everything but its name stripped, and was saved that way.
    const item = {
      info: { type: 'http', name: 'No method' },
      http: { url: 'https://api.example.test', headers: 'oops' },
      settings: { timeout: 5 },
    };
    const collection = importDocument({ items: [item] });
    expect(requestOf(collection.items[0]) as HttpRequest).toMatchObject({
      method: 'GET',
      url: 'https://api.example.test',
      headers: [],
    });
    expect(internalToOC(collection).items).toEqual([item]);
  });

  it('keeps fields it does not model in an unedited item', () => {
    const item = {
      info: { type: 'http', name: 'R', description: null },
      http: {
        method: 'GET',
        url: 'u',
        headers: [
          { name: 'A', value: '1', disabled: true, description: { content: 'c', type: 't' } },
        ],
        auth: { type: 'awsv4', accessKeyId: 'a', profileName: 'p' },
      },
    };
    expect(internalToOC(importDocument({ items: [item] })).items).toEqual([item]);
  });

  it.each([
    { type: 'oauth1', consumerKey: 'k', privateKey: { type: 'text', value: 'PEM' }, verifier: 'v' },
    { type: 'ntlm', username: 'u', workstation: 'w' },
    { type: 'awsv4', accessKeyId: 'a', extra: 'e' },
    { type: 'apikey', key: 'k', value: 'v', extra: 'e' },
  ])('keeps $type auth fields it does not model in an unedited item', (auth) => {
    const item = { info: { type: 'http', name: 'R' }, http: { method: 'GET', url: 'u', auth } };
    expect(internalToOC(importDocument({ items: [item] })).items).toEqual([item]);
  });

  it.each(['', ' null'])('loads a file whose keys were left blank (`items:%s`)', (nothing) => {
    const { items } = ocToInternal(
      parseOpenCollectionYAML(`opencollection: 1.0.0
info: { name: C }
config:${nothing}
extensions:${nothing}
items:
  - info: { type: http, name: R }
    http:
      method: GET
      url: u
      headers:
        - { name: X, value: 8 }
      params:${nothing}
      body:${nothing}
      auth:${nothing}
    runtime:${nothing}
    settings:${nothing}
  - info: { type: folder, name: F }
    items:${nothing}
`)
    );
    expect(requestOf(items[0])).toMatchObject({
      headers: [{ key: 'X', value: '8' }],
      params: [],
      body: { type: 'none' },
    });
    expect(items[1]).toMatchObject({ name: 'F', items: [] });
  });

  it('reads unquoted YAML numbers in auth and form fields as text', () => {
    const http = importHttp({
      auth: { type: 'basic', username: 'u', password: 12345 },
      body: { type: 'form-urlencoded', data: [{ name: 'age', value: 30 }] },
    });
    expect(http.auth.basic?.password).toBe('12345');
    expect(http.body.formData?.[0]?.value).toBe('30');
  });

  it('names the row that is wrong, not just its list', () => {
    const result = httpRequestSchema.safeParse({
      info: { type: 'http', name: 'R' },
      http: {
        url: 'u',
        headers: [
          { name: 'A', value: '1' },
          { name: 'B', value: '2', enabled: 'maybe' },
        ],
      },
    });
    expect(result.error?.issues[0]?.path).toEqual(['http', 'headers', 1, 'enabled']);
  });

  it('reads an item without a method as GET, and an empty items list', () => {
    const collection = importDocument({
      items: [
        {
          info: { type: 'http', name: 'R' },
          http: { url: 'u', headers: [{ name: 'X', value: 8 }] },
        },
        { info: { type: 'folder', name: 'F' }, items: null },
      ],
    });
    expect(requestOf(collection.items[0])).toMatchObject({
      method: 'GET',
      headers: [{ key: 'X', value: '8' }],
    });
    expect(collection.items[1]).toMatchObject({ name: 'F', type: 'folder', items: [] });
  });

  it('exports the params of an edited GraphQL request', () => {
    const request: HttpRequest = {
      ...importHttp({}),
      body: { type: 'graphql', raw: '{ me }' },
      params: [{ id: 'p', key: 'tenant', value: 't', enabled: true }],
    };
    const collection: Collection = {
      id: 'c',
      name: 'C',
      items: [{ id: 'i', name: 'G', type: 'request', request }],
    };
    const reloaded = ocToInternal(internalToOC(collection));
    expect((requestOf(reloaded.items[0]) as HttpRequest).params).toMatchObject([
      { key: 'tenant', value: 't', enabled: true },
    ]);
  });

  it('reads unquoted YAML scalars and empty values in rows as text', () => {
    const http = importHttp({
      headers: [
        { name: 'X-Port', value: 8080 },
        { name: 'X-Flag', value: true },
        { name: 'X-Empty', value: null },
      ],
    });
    expect(http.headers.map((h) => h.value)).toEqual(['8080', 'true', '']);
  });
});
