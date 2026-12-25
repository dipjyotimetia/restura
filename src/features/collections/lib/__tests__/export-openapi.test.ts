import { describe, expect, it } from 'vitest';
import type { Collection, HttpRequest } from '@/types';
import { exportToOpenAPI } from '../exporters';

const req = (id: string, method: string, url: string): Collection['items'][number] => ({
  id,
  name: id,
  type: 'request',
  request: {
    id,
    name: id,
    type: 'http',
    method,
    url,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  } satisfies HttpRequest,
});

const collection = (items: Collection['items']): Collection => ({
  id: 'c',
  name: 'C',
  items,
});

type Doc = { paths: Record<string, Record<string, unknown>> };

describe('exportToOpenAPI — extension methods (#857)', () => {
  it('skips methods that are not OpenAPI 3.0 operation keys, with a warning', () => {
    const warnings: string[] = [];
    const doc = exportToOpenAPI(
      collection([
        req('list', 'GET', 'https://api.example.com/items'),
        req('find', 'PROPFIND', 'https://api.example.com/items'),
        req('only-ext', 'QUERY', 'https://api.example.com/search'),
      ]),
      warnings
    ) as Doc;

    expect(Object.keys(doc.paths['/items'] ?? {})).toEqual(['get']);
    expect(doc.paths).not.toHaveProperty('/search');
    expect(warnings).toEqual([
      'OpenAPI 3.0 has no operation for PROPFIND — skipped "find"',
      'OpenAPI 3.0 has no operation for QUERY — skipped "only-ext"',
    ]);
  });

  it('maps a stored lower-case known method onto its operation key', () => {
    const doc = exportToOpenAPI(
      collection([req('create', 'post', 'https://api.example.com/items')])
    ) as Doc;
    expect(Object.keys(doc.paths['/items'] ?? {})).toEqual(['post']);
  });
});

describe('exportToOpenAPI: secrets and servers', () => {
  const withBody = (type: 'json' | 'graphql' | 'x-www-form-urlencoded', raw: string) => {
    const item = req('login', 'POST', 'https://api.example.com/login');
    (item.request as HttpRequest).body = { type, raw };
    return JSON.stringify(exportToOpenAPI(collection([item])));
  };

  it('leaves a credential in a JSON body out of the example, but not out of the schema', () => {
    const doc = withBody('json', '{"user":"ann","password":"hunter2","list":[{"token":"t0p"}]}');
    expect(doc).not.toMatch(/hunter2|t0p/);
    expect(doc).toContain('"example":{"user":"ann","list":[{}]}');
    expect(doc).toContain('"password":{"type":"string"}');
  });

  it('blanks what a credential field holds when it is a list or an object', () => {
    const doc = withBody('json', '{"password":["hunter2"],"secret":{"value":"s3","n":[{"a":1}]}}');
    expect(doc).not.toMatch(/hunter2|s3/);
    expect(doc).toContain('"example":{"password":[],"secret":{"value":"","n":[]}}');
  });

  it('blanks a credential in a form body', () => {
    const form = withBody('x-www-form-urlencoded', 'password=hunter2&user=ann');
    expect(form).not.toContain('hunter2');
    expect(form).toContain('user=ann');
  });

  it('leaves out a text body that gives a credential a value, and keeps any other', () => {
    expect(withBody('graphql', 'mutation { login(password: "hunter2") { id } }')).not.toContain(
      'example":'
    );
    expect(withBody('json', '{"id":{{id}},"user":"ann"}')).toContain('{{id}}');
  });

  it('writes a GraphQL body as the JSON that is sent, without credentials', () => {
    const item = req('find', 'POST', 'https://api.example.com/graphql');
    (item.request as HttpRequest).body = {
      type: 'graphql',
      raw: 'query Find($id: ID!) { a(id: $id) { b } }',
      graphqlVariables: '{"id":9007199254740993,"password":"hunter2"}',
      graphqlOperationName: 'Find',
    };
    const text = JSON.stringify(exportToOpenAPI(collection([item])));
    expect(text).not.toContain('hunter2');
    expect(text).toContain(
      '"example":{"query":"query Find($id: ID!) { a(id: $id) { b } }","variables":{"id":9007199254740993},"operationName":"Find"}'
    );
  });

  it('keeps the digits of a large ID in a JSON example', () => {
    const doc = withBody('json', '{"id":9007199254740993,"n":1.0}');
    expect(doc).toContain('"example":{"id":9007199254740993,"n":1.0}');
    expect(doc).toContain('"id":{"type":"number"}');
  });

  it('warns when a request with an unknown server falls under another one', () => {
    const warnings: string[] = [];
    exportToOpenAPI(
      collection([
        req('known', 'GET', 'https://api.example.com/a'),
        req('unknown', 'GET', '{{other}}/b'),
      ]),
      warnings
    );
    expect(warnings).toEqual([expect.stringContaining('"unknown"')]);
    expect(warnings[0]).toContain('https://api.example.com');
  });
});

describe('exportToOpenAPI: sparse requests', () => {
  type Operation = {
    operationId: string;
    parameters?: Array<{ name: string; in: string; example?: string }>;
    requestBody?: { content: Record<string, { schema: object; example?: unknown }> };
    security?: object[];
  };
  const operation = (patch: Partial<HttpRequest>, name = 'r') => {
    const item = { ...req('r', 'POST', 'https://api.example.com'), name };
    item.request = { ...(item.request as HttpRequest), ...patch };
    const empty = { id: 'f', name: 'Empty', type: 'folder' as const };
    const doc = exportToOpenAPI(collection([empty, item])) as Doc;
    return doc.paths['/']?.post as Operation;
  };

  it('describes a request to a bare host at `/`, with an id even without a usable name', () => {
    expect(operation({}, '日本').operationId).toMatch(/^[\w-]{36}$/);
    expect(operation({}, 'Get it!').operationId).toBe('Get_it');
  });

  it('names a server when the collection has none', () => {
    expect(exportToOpenAPI(collection([]))).toMatchObject({
      servers: [{ url: 'https://api.example.com' }],
      paths: {},
    });
  });

  it('gives no example for a blank or secret row', () => {
    const row = { id: 'x', enabled: true };
    const { parameters } = operation({
      params: [
        { ...row, key: 'q', value: '' },
        { ...row, key: 'page', value: '2' },
      ],
      headers: [
        { ...row, key: 'X-Api-Key', value: 'k' },
        { ...row, key: 'X-Mine', value: 'm', secret: true },
      ],
    });
    expect(parameters?.map((p) => [p.in, p.name, p.example])).toEqual([
      ['query', 'q', undefined],
      ['query', 'page', '2'],
      ['header', 'X-Api-Key', undefined],
      ['header', 'X-Mine', undefined],
    ]);
  });

  it('leaves a `:name` segment that is no path variable as text', () => {
    const variable = { id: 'v', key: 'id', value: '1', enabled: true };
    const item = req('r', 'GET', 'https://api.example.com/v1/:id/:batch');
    item.request = { ...(item.request as HttpRequest), pathVariables: [variable] };
    const doc = exportToOpenAPI(collection([item])) as Doc;
    expect(Object.keys(doc.paths)).toEqual(['/v1/{id}/:batch']);
  });

  it.each<[HttpRequest['body'], string, object]>([
    [
      { type: 'json', raw: '{"a":[],"b":null,"c":[1]}' },
      'application/json',
      {
        type: 'object',
        properties: {
          a: { type: 'array', items: {} },
          b: { nullable: true },
          c: { type: 'array', items: { type: 'number' } },
        },
      },
    ],
    [{ type: 'protobuf', raw: 'x' }, 'text/plain', { type: 'string' }],
  ])('describes the body %j', (body, mime, schema) => {
    expect(operation({ body }).requestBody?.content[mime]?.schema).toEqual(schema);
  });

  it('describes form fields: a file, a repeated name and a described one', () => {
    const row = { id: 'x', enabled: true, value: 'v', type: 'text' as const };
    const { requestBody } = operation({
      body: {
        type: 'form-data',
        formData: [
          { ...row, key: 'doc', type: 'file' },
          { ...row, key: 'tag' },
          { ...row, key: 'tag' },
          { ...row, key: 'note', value: '', description: 'why' },
        ],
      },
    });
    expect(requestBody?.content['multipart/form-data']?.schema).toEqual({
      type: 'object',
      properties: {
        doc: { type: 'string', format: 'binary' },
        tag: { type: 'array', items: { type: 'string', example: 'v' } },
        note: { type: 'string', description: 'why' },
      },
    });
  });

  it.each<[HttpRequest['auth']['type'], object[] | undefined]>([
    ['basic', [{ basicAuth: [] }]],
    ['oauth2', [{ bearerAuth: [] }]],
    ['digest', undefined],
  ])('names the security scheme of %s auth', (type, security) => {
    expect(operation({ auth: { type } }).security).toEqual(security);
  });
});
