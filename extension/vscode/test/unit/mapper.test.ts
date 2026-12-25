import { describe, expect, it } from 'vitest';
import { mapHttpElementToSpec, resolveVars } from '../../src/offering3_codelens/ocRequestMapper';

const VARS = { API_BASE: 'https://api.example.com', TOKEN: 'abc123' };

describe('resolveVars', () => {
  it('substitutes known refs and leaves unknown ones intact', () => {
    expect(resolveVars('{{API_BASE}}/x/{{MISSING}}', VARS)).toBe(
      'https://api.example.com/x/{{MISSING}}'
    );
  });

  it('resolves variable names containing spaces and other chars', () => {
    const vars = { 'base url': 'https://x', api$key: 'secret' };
    expect(resolveVars('{{ base url }}/v?k={{api$key}}', vars)).toBe('https://x/v?k=secret');
  });
});

describe('mapHttpElementToSpec', () => {
  const withAuth = (auth: Record<string, unknown>) => ({
    info: { type: 'http', name: 'r' },
    http: { method: 'GET', url: 'https://api.example.com/x', auth },
  });

  it('names an API key header for redirects', () => {
    const { spec } = mapHttpElementToSpec(
      withAuth({ type: 'apikey', key: 'X-{{NAME}}', value: 'v', placement: 'header' }),
      { NAME: 'Unusual' }
    );
    expect(spec.headers?.['X-Unusual']).toBe('v');
    expect(spec.redirectPolicy).toEqual({ stripOnOriginChange: ['X-Unusual'] });
  });

  it('names nothing for a query API key or bearer auth', () => {
    expect(
      mapHttpElementToSpec(
        withAuth({ type: 'apikey', key: 'k', value: 'v', placement: 'query' }),
        {}
      ).spec.redirectPolicy
    ).toBeUndefined();
    expect(
      mapHttpElementToSpec(withAuth({ type: 'bearer', token: 't' }), {}).spec.redirectPolicy
    ).toBeUndefined();
  });

  it('marks header/query auth as configured so URL userinfo is not sent as Basic', () => {
    expect(mapHttpElementToSpec(withAuth({ type: 'bearer', token: 't' }), {}).spec.auth).toEqual({
      type: 'bearer',
    });
    expect(
      mapHttpElementToSpec(withAuth({ type: 'basic', username: 'u', password: 'p' }), {}).spec.auth
    ).toEqual({ type: 'basic' });
    expect(
      mapHttpElementToSpec(
        withAuth({ type: 'apikey', key: 'k', value: 'v', placement: 'query' }),
        {}
      ).spec.auth
    ).toEqual({ type: 'api-key' });
    expect(mapHttpElementToSpec(withAuth({ type: 'none' }), {}).spec.auth).toBeUndefined();
  });

  it('maps method, url, enabled headers/params with var resolution', () => {
    const doc = {
      info: { type: 'http', name: 'r' },
      http: {
        method: 'GET',
        url: '{{API_BASE}}/posts',
        headers: [
          { name: 'Accept', value: 'application/json' },
          { name: 'X-Off', value: 'no', enabled: false },
        ],
        params: [{ name: 'q', value: 'hi' }],
      },
    };
    const { spec } = mapHttpElementToSpec(doc, VARS);
    expect(spec.url).toBe('https://api.example.com/posts?q=hi');
    expect(spec.headers).toEqual({ Accept: 'application/json' });
    expect(spec.params).toEqual({});
  });

  it('applies bearer auth as an Authorization header with resolved vars', () => {
    const doc = {
      info: { type: 'http', name: 'r' },
      http: { method: 'GET', url: 'https://x', auth: { type: 'bearer', token: '{{TOKEN}}' } },
    };
    const { spec } = mapHttpElementToSpec(doc, VARS);
    expect(spec.headers?.['Authorization']).toBe('Bearer abc123');
  });

  it('applies basic auth as base64', () => {
    const doc = {
      info: { type: 'http', name: 'r' },
      http: {
        method: 'GET',
        url: 'https://x',
        auth: { type: 'basic', username: 'u', password: 'p' },
      },
    };
    const { spec } = mapHttpElementToSpec(doc, VARS);
    expect(spec.headers?.['Authorization']).toBe(`Basic ${Buffer.from('u:p').toString('base64')}`);
  });

  it('maps a raw json body', () => {
    const doc = {
      info: { type: 'http', name: 'r' },
      http: {
        method: 'POST',
        url: 'https://x',
        body: { raw: { format: 'json', value: '{"a":1}' } },
      },
    };
    const { spec } = mapHttpElementToSpec(doc, VARS);
    expect(spec.bodyType).toBe('json');
    expect(spec.data).toBe('{"a":1}');
  });

  it('forwards awsv4 as wire-signed auth (renamed fields)', () => {
    const doc = {
      info: { type: 'http', name: 'r' },
      http: {
        method: 'GET',
        url: 'https://x',
        auth: {
          type: 'awsv4',
          accessKeyId: 'AK',
          secretAccessKey: 'SK',
          region: 'us-east-1',
          service: 's3',
        },
      },
    };
    const { spec } = mapHttpElementToSpec(doc, VARS);
    expect(spec.auth?.type).toBe('aws-signature');
    expect(spec.auth?.awsSignature?.accessKey).toBe('AK');
    expect(spec.auth?.awsSignature?.secretKey).toBe('SK');
  });

  it('warns on an unsupported auth type instead of throwing', () => {
    const doc = {
      info: { type: 'http', name: 'r' },
      http: {
        method: 'GET',
        url: 'https://x',
        auth: { type: 'digest', username: 'u', password: 'p' },
      },
    };
    const { warnings } = mapHttpElementToSpec(doc, VARS);
    expect(warnings.some((w) => w.includes('digest'))).toBe(true);
  });

  it('throws when method/url are missing', () => {
    expect(() => mapHttpElementToSpec({ info: { type: 'http' }, http: {} }, VARS)).toThrow();
  });

  it('coerces a non-string (YAML number) raw body value instead of throwing', () => {
    const doc = {
      info: { type: 'http', name: 'r' },
      http: { method: 'POST', url: 'https://x', body: { raw: { format: 'text', value: 12345 } } },
    };
    const { spec } = mapHttpElementToSpec(doc, VARS);
    expect(spec.bodyType).toBe('text');
    expect(spec.data).toBe('12345');
  });
});

describe('mapHttpElementToSpec bodies and rows', () => {
  const map = (http: Record<string, unknown>) =>
    mapHttpElementToSpec({ http: { method: 'POST', url: 'https://x.test', ...http } }, VARS);

  it('sends spec-shaped bodies, as Bruno writes them', () => {
    expect(map({ body: { type: 'json', data: '{"t":"{{TOKEN}}"}' } }).spec).toMatchObject({
      bodyType: 'json',
      data: '{"t":"abc123"}',
    });
    expect(
      map({
        body: {
          type: 'form-urlencoded',
          data: [
            { name: 'a', value: '{{TOKEN}}' },
            { name: 'b', value: '2', disabled: true },
          ],
        },
      }).spec
    ).toMatchObject({ bodyType: 'form-urlencoded', formData: [{ name: 'a', value: 'abc123' }] });
  });

  it('sends the selected body variant', () => {
    const body = [
      { title: 'a', body: { type: 'text', data: 'a' } },
      { title: 'b', selected: true, body: { type: 'text', data: 'b' } },
    ];
    expect(map({ body })).toMatchObject({ spec: { bodyType: 'text', data: 'b' }, warnings: [] });
  });

  it('warns about spec bodies it cannot send', () => {
    expect(map({ body: { type: 'multipart-form', data: [] } }).warnings).toHaveLength(1);
    expect(map({ body: { type: 'file', data: [] } }).warnings).toHaveLength(1);
  });

  it("sends the form rows of Restura's own exports, which are keyed by `key`", () => {
    const parts = [
      { id: '1', key: 'a', value: '1', enabled: true, type: 'text' },
      { id: '2', key: 'b', value: '2', enabled: false, type: 'text' },
    ];
    expect(map({ body: { formUrlEncoded: { parts } } }).spec.formData).toEqual([
      { name: 'a', value: '1' },
    ]);
  });

  it('leaves out headers and params turned off with `disabled`', () => {
    const rows = [{ name: 'off', value: '1', disabled: true }];
    expect(map({ headers: rows, params: rows }).spec).toMatchObject({ headers: {}, params: {} });
  });

  it('sends a query that Bruno wrote in the URL and in the rows once', () => {
    const { spec } = map({
      url: 'https://x.test/a?page=2&q=a%2Bb&own=1#top',
      params: [
        { name: 'page', value: '2', type: 'query' },
        { name: 'q', value: 'a+b', type: 'query' },
        { name: 'off', value: '1', disabled: true },
        'no row',
      ],
    });
    expect(spec.url).toBe('https://x.test/a?own=1&page=2&q=a%2Bb#top');
  });

  it('puts path params in the URL, not the query', () => {
    const { spec } = map({
      url: 'https://x.test/users/:id/posts',
      params: [
        { name: 'id', value: '{{TOKEN}}', type: 'path' },
        { name: 'q', value: '1', type: 'query' },
      ],
    });
    expect(spec.url).toBe('https://x.test/users/abc123/posts?q=1');
  });

  it('lets a query-placed API key replace a typed row of the same name', () => {
    const { spec } = map({
      url: 'https://x.test/a',
      params: [{ name: 'api_key', value: 'typed' }],
      auth: { type: 'apikey', key: 'api_key', value: 'real', placement: 'query' },
    });
    expect(spec).toMatchObject({ url: 'https://x.test/a', params: { api_key: 'real' } });
  });

  it('sends repeated query names and typed characters as the app does', () => {
    const params = [
      { name: 'id', value: '1' },
      { name: 'id', value: '2,3' },
      { name: 'q', value: 'a%20b' },
      { name: '{{TOKEN}}', value: '1' },
    ];
    expect(map({ url: 'https://x.test/a#top', params }).spec.url).toBe(
      'https://x.test/a?id=1&id=2,3&q=a%20b&abc123=1#top'
    );
  });

  it('sends a request without a method as GET, as the app does', () => {
    expect(mapHttpElementToSpec({ http: { url: 'https://x.test' } }, {}).spec.method).toBe('GET');
    expect(map({ url: 'https://x.test', method: '' }).spec.method).toBe('GET');
  });

  it('sends unquoted YAML numbers', () => {
    const { spec } = map({ url: 'https://x.test', headers: [{ name: 'X-Version', value: 2 }] });
    expect(spec.headers).toMatchObject({ 'X-Version': '2' });
  });
});
