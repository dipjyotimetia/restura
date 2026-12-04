import { describe, expect, it } from 'vitest';
import { checkExchange, formatViolations, pathForReason } from './check';
import {
  CONTRACT_FIXTURE_CONFORMING,
  CONTRACT_FIXTURE_PATH,
  CONTRACT_FIXTURE_SPEC,
  CONTRACT_FIXTURE_VIOLATING,
  CONTRACT_FIXTURE_VIOLATION_PATHS,
} from './fixtures';
import { dereferenceLocalRefs, loadContractFromText } from './spec';

const contract = loadContractFromText(CONTRACT_FIXTURE_SPEC);
const url = `https://api.example.com${CONTRACT_FIXTURE_PATH}`;

describe('loadContractFromText', () => {
  it('parses YAML, resolves internal $refs and picks the draft from the version', () => {
    expect(contract.schemaDialect).toBe('draft-07');
    const op = contract.spec.paths?.['/users/{id}']?.get as {
      responses: Record<string, { content: Record<string, { schema: Record<string, unknown> }> }>;
    };
    const schema = op.responses['200']?.content['application/json']?.schema ?? {};
    expect(schema.required).toEqual(['id', 'name']);
    expect(schema.$ref).toBeUndefined();
  });

  it('maps OpenAPI 3.1 to 2020-12 and accepts JSON', () => {
    const c = loadContractFromText(JSON.stringify({ openapi: '3.1.0', paths: {} }));
    expect(c.schemaDialect).toBe('2020-12');
  });

  it('rejects text that is not an OpenAPI document', () => {
    expect(() => loadContractFromText('just: a map')).toThrow(/openapi/);
    expect(() => loadContractFromText('{ not json')).toThrow(/Failed to parse/);
  });

  it('survives a cyclic $ref and throws on a dangling one', () => {
    const cyclic = dereferenceLocalRefs({
      a: { $ref: '#/b' },
      b: { type: 'object', properties: { self: { $ref: '#/b' } } },
    }) as unknown as { a: { properties: { self: unknown } } };
    expect(cyclic.a.properties.self).toBe(cyclic.a);
    expect(() => dereferenceLocalRefs({ a: { $ref: '#/nope' } })).toThrow(/Unresolvable/);
  });
});

describe('checkExchange', () => {
  it('passes a conforming response', async () => {
    const check = await checkExchange({
      contract,
      method: 'GET',
      url,
      ...CONTRACT_FIXTURE_CONFORMING,
    });
    expect(check).toMatchObject({ status: 'pass', operationId: 'getUser', violations: [] });
  });

  it('reports each violation with its JSON path', async () => {
    const check = await checkExchange({
      contract,
      method: 'GET',
      url,
      ...CONTRACT_FIXTURE_VIOLATING,
    });
    expect(check.status).toBe('fail');
    expect(check.violations.map((v) => v.path).sort()).toEqual(CONTRACT_FIXTURE_VIOLATION_PATHS);
    expect(formatViolations(check.violations)).toContain('/id:');
  });

  it('skips a request the spec does not describe and a missing response', async () => {
    const other = await checkExchange({
      contract,
      method: 'GET',
      url: 'https://api.example.com/health',
      ...CONTRACT_FIXTURE_CONFORMING,
    });
    expect(other.status).toBe('skipped');
    const none = await checkExchange({
      contract,
      method: 'GET',
      url,
      status: 0,
      headers: {},
      body: 'boom',
    });
    expect(none.status).toBe('skipped');
  });

  it('pins the operation by contractRef and fails an unknown one', async () => {
    const pinned = await checkExchange({
      contract,
      method: 'GET',
      url: 'https://api.example.com/anything',
      operationId: 'getUser',
      ...CONTRACT_FIXTURE_VIOLATING,
    });
    expect(pinned.status).toBe('fail');
    const unknown = await checkExchange({
      contract,
      method: 'GET',
      url,
      operationId: 'nope',
      ...CONTRACT_FIXTURE_CONFORMING,
    });
    expect(unknown.violations[0]?.keyword).toBe('contract-ref');
  });

  it('fails an undeclared status', async () => {
    const check = await checkExchange({
      contract,
      method: 'GET',
      url,
      status: 500,
      headers: {},
      body: '',
    });
    expect(check.violations[0]?.keyword).toBe('status');
  });
});

describe('pathForReason', () => {
  it('keeps only the path of a resolved URL', () => {
    expect(pathForReason('https://alice:pw@api.test/users/42?api_key=SECRET#frag')).toBe(
      '/users/42'
    );
    expect(pathForReason('http://host.test')).toBe('/');
    expect(pathForReason('/v1/x?token=abc')).toBe('/v1/x');
  });
});
