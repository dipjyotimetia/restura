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

  it('blanks a credential in a body kept as text', () => {
    const json = withBody('json', '{"id":{{id}},"password":"hunter2","user":"ann"}');
    expect(json).not.toContain('hunter2');
    expect(json).toContain('ann');
    const form = withBody('x-www-form-urlencoded', 'password=hunter2&user=ann');
    expect(form).not.toContain('hunter2');
    expect(form).toContain('user=ann');
  });

  it('blanks lists, objects and numbers a credential field holds in text', () => {
    const json = withBody(
      'json',
      '{"id":{{id}},"password":["hunter2","a]"],"secret":{"v":"s3"},"apiKey":12345,"token":{{t}},"user":"ann"}'
    );
    expect(json).not.toMatch(/hunter2|s3|12345/);
    expect(json).toContain(
      JSON.stringify('{"id":{{id}},"password":"","secret":"","apiKey":"","token":"","user":"ann"}')
    );
    const graphql = withBody('graphql', '{"query":"q","variables":{"password":["hunter2"]}}');
    expect(graphql).not.toContain('hunter2');
    expect(withBody('json', '{"id":{{id}},"password":["hunter2"')).not.toContain('hunter2');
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
