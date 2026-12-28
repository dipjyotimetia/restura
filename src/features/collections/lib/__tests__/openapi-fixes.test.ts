import { describe, expect, it } from 'vitest';
import type { HttpRequest } from '@/types';
import { importOpenAPICollection } from '../importers';
import { generateExampleFromSchema } from '../importers/openapiExamples';
import type { ImportWarning } from '../importers/types';
import { validateImportedCollection } from '../importers/validateImported';

function firstRequest(c: Awaited<ReturnType<typeof importOpenAPICollection>>): HttpRequest {
  const item = c.items[0];
  if (!item?.request) throw new Error('no request');
  return item.request as HttpRequest;
}

function doc(extra: Record<string, unknown>, op: Record<string, unknown> = {}, pathExtra = {}) {
  return {
    openapi: '3.0.0',
    info: { title: 'T', version: '1' },
    servers: [{ url: 'https://api.example.com' }],
    paths: { '/things/{id}': { ...pathExtra, get: { summary: 'get', responses: {}, ...op } } },
    ...extra,
  };
}

describe('OpenAPI import fixes', () => {
  it('dedupes path-level and operation-level params by (in,name); operation wins', async () => {
    const c = await importOpenAPICollection(
      doc(
        {},
        { parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', default: 50 } }] },
        {
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
            { name: 'sort', in: 'query', schema: { type: 'string', default: 'asc' } },
          ],
        }
      )
    );
    const r = firstRequest(c);
    expect(r.params.map((p) => [p.key, p.value])).toEqual([
      ['limit', '50'],
      ['sort', 'asc'],
    ]);
  });

  it('maps http scheme case-insensitively', async () => {
    const c = await importOpenAPICollection(
      doc(
        { components: { securitySchemes: { b: { type: 'http', scheme: 'Bearer' } } } },
        { security: [{ b: [] }] }
      )
    );
    expect(firstRequest(c).auth.type).toBe('bearer');
  });

  it('maps cookie apiKey to a Cookie header, not a header named after the cookie', async () => {
    const c = await importOpenAPICollection(
      doc(
        { components: { securitySchemes: { k: { type: 'apiKey', in: 'cookie', name: 'sid' } } } },
        { security: [{ k: [] }] }
      )
    );
    const r = firstRequest(c);
    expect(r.auth.type).toBe('none');
    expect(r.headers.find((h) => h.key === 'sid')).toBeUndefined();
    expect(r.headers.find((h) => h.key === 'Cookie')?.value).toBe('sid=');
  });

  it('warns for unmapped openIdConnect', async () => {
    const warnings: ImportWarning[] = [];
    const c = await importOpenAPICollection(
      doc(
        {
          components: {
            securitySchemes: {
              o: { type: 'openIdConnect', openIdConnectUrl: 'https://x/.well-known' },
            },
          },
        },
        { security: [{ o: [] }] }
      ),
      warnings
    );
    expect(firstRequest(c).auth.type).toBe('none');
    expect(
      warnings.some((w) => w.kind === 'unmodelled-construct' && /openIdConnect/.test(w.detail))
    ).toBe(true);
  });

  it('keeps falsy media-type examples (0 / false)', async () => {
    const mk = (example: unknown) =>
      doc(
        {},
        {
          requestBody: {
            content: { 'application/json': { example, schema: { type: 'integer' } } },
          },
        }
      );
    const zero = firstRequest(await importOpenAPICollection(mk(0)));
    expect(zero.body.raw).toBe('0');
    const no = firstRequest(await importOpenAPICollection(mk(false)));
    expect(no.body.raw).toBe('false');
  });

  it('defines collection variables for path params', async () => {
    const c = await importOpenAPICollection(
      doc(
        {},
        {
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', example: 'abc' } },
          ],
        }
      )
    );
    expect(firstRequest(c).url).toBe('{{baseUrl}}/things/{{id}}');
    expect(c.variables?.find((v) => v.key === 'id')?.value).toBe('abc');
  });

  it('notes non-primary servers', async () => {
    const warnings: ImportWarning[] = [];
    await importOpenAPICollection(
      doc({
        servers: [{ url: 'https://a.example.com' }, { url: 'https://b.example.com' }],
      }),
      warnings
    );
    expect(
      warnings.some((w) => w.kind === 'unmodelled-construct' && /b\.example\.com/.test(w.detail))
    ).toBe(true);
  });
});

/** OAS 3.1 keywords are wider than the 3.0 schema type. */
const example = (schema: object) => generateExampleFromSchema(schema);

describe('OpenAPI schema examples', () => {
  it('merges allOf parts with the properties beside them', () => {
    expect(
      example({
        allOf: [{ type: 'object', properties: { id: { type: 'integer' } } }],
        properties: { name: { type: 'string' } },
      })
    ).toEqual({ id: 0, name: 'string' });
  });

  it('merges a oneOf branch with the shared properties', () => {
    expect(
      example({
        type: 'object',
        properties: { kind: { type: 'string' } },
        oneOf: [{ type: 'null' }, { properties: { size: { type: 'integer', minimum: 3 } } }],
      })
    ).toEqual({ kind: 'string', size: 3 });
  });

  it('keeps an enum wrapped in allOf', () => {
    expect(example({ allOf: [{ type: 'string', enum: ['open', 'shut'] }] })).toBe('open');
    expect(example({ allOf: [{ description: 'x' }], type: 'boolean' })).toBe(false);
  });

  it('reads OAS 3.1 types, const and examples', () => {
    expect(example({ type: ['null', 'string'] })).toBe('string');
    expect(example({ type: ['null'] })).toBeNull();
    expect(example({ const: 'v1' })).toBe('v1');
    expect(example({ type: 'integer', examples: [7, 8] })).toBe(7);
  });

  it('infers a type the spec left out', () => {
    expect(example({ properties: { a: { enum: [2] } } })).toEqual({ a: 2 });
    expect(example({ items: { type: 'boolean' } })).toEqual([false]);
    expect(example({})).toBeUndefined();
  });
});

describe('OpenAPI parameter and form values', () => {
  it('writes object examples as JSON and keeps lists and falsy values', async () => {
    const c = await importOpenAPICollection(
      doc(
        {},
        {
          parameters: [
            { name: 'filter', in: 'query', example: { a: 1 } },
            { name: 'ids', in: 'query', example: [1, 2] },
            { name: 'page', in: 'query', schema: { type: 'integer', default: 0 } },
            { name: 'X-Meta', in: 'header', example: { b: 2 } },
            { name: 'pref', in: 'cookie', schema: { type: 'string', examples: ['dark'] } },
          ],
        }
      )
    );
    const r = firstRequest(c);
    expect(r.params.map((p) => p.value)).toEqual(['{"a":1}', '1,2', '0']);
    expect(r.headers.map((h) => h.value)).toEqual(['{"b":2}', 'pref=dark']);
  });

  it('collects form fields from allOf and nullable types', async () => {
    const c = await importOpenAPICollection(
      doc(
        {},
        {
          requestBody: {
            content: {
              'multipart/form-data': {
                schema: {
                  allOf: [{ properties: { count: { type: ['integer', 'null'] } } }],
                  properties: {
                    state: { enum: ['on', 'off'] },
                    file: { type: ['string', 'null'], contentMediaType: 'image/png' },
                  },
                },
              },
            },
          },
        }
      )
    );
    expect(firstRequest(c).body.formData?.map((f) => [f.key, f.value, f.type])).toEqual([
      ['count', '0', 'text'],
      ['state', 'on', 'text'],
      ['file', '', 'file'],
    ]);
  });

  it('keeps a falsy Swagger 2 body example', async () => {
    const c = await importOpenAPICollection({
      swagger: '2.0',
      info: { title: 'T', version: '1' },
      host: 'a.test',
      paths: {
        '/flag': {
          put: {
            responses: {},
            parameters: [{ name: 'body', in: 'body', schema: { type: 'boolean', example: false } }],
          },
        },
      },
    });
    expect(firstRequest(c).body.raw).toBe('false');
  });

  it('skips empty paths, empty parameter entries and a server without a url', async () => {
    const spec = doc({ servers: ['https://x.test'] }, { parameters: [null] });
    const c = await importOpenAPICollection({
      ...spec,
      paths: { '/empty': null, ...spec.paths },
    });
    expect(c.items).toHaveLength(1);
    expect(firstRequest(c).params).toEqual([]);
  });

  it('reads unquoted YAML numbers, a blank title and a blank property schema', async () => {
    const c = await importOpenAPICollection({
      openapi: 3.1,
      info: { title: null, version: 1 },
      paths: {
        '/x': {
          post: {
            summary: 404,
            tags: [2024],
            parameters: [{ name: 7, in: 'query', schema: { type: 'string', example: 5 } }],
            requestBody: {
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { id: { type: 'integer' }, note: null } },
                },
              },
            },
            responses: {},
          },
        },
      },
    });
    expect(validateImportedCollection(c)).toEqual({ ok: true });
    expect(c.name).toBe('Imported API');
    expect(c.items[0]?.name).toBe('2024');
    expect(c.items[0]?.items?.[0]?.name).toBe('404');
    const request = c.items[0]?.items?.[0]?.request as HttpRequest;
    expect(request.params.map((p) => [p.key, p.value])).toEqual([['7', '5']]);
    expect(JSON.parse(request.body.raw ?? '')).toMatchObject({ id: 0 });
  });

  it.each([
    [2, 'swagger'],
    [3, 'openapi'],
  ])('accepts an unquoted `%s.0` %s version', async (version, field) => {
    const c = await importOpenAPICollection({
      [field]: version,
      info: { title: 'T', version: 1.5 },
      paths: { '/a': { get: { responses: {} } } },
    });
    expect(c.items).toHaveLength(1);
  });
});
