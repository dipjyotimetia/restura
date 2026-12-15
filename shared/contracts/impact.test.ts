import { describe, expect, it } from 'vitest';
import { compareOpenApiImpact, IMPACT_MAX_BYTES } from './impact';

const sha = '0'.repeat(40);
const doc = (type: unknown, path = '/orders', id = 'readOrders') =>
  JSON.stringify({
    openapi: '3.1.0',
    paths: {
      [path]: {
        get: {
          operationId: id,
          responses: {
            200: {
              content: {
                'application/json': { schema: type },
              },
            },
          },
        },
      },
    },
  });
const compare = (before: string, after: string, map = '{"readOrders":["case-1"]}') =>
  compareOpenApiImpact(before, after, map, sha, sha);

describe('OpenAPI impact', () => {
  it('maps a changed response without claiming a run', () => {
    const result = compare(doc({ type: 'string' }), doc({ type: 'number' }));
    expect(result.findings).toEqual([
      {
        operation: 'GET /orders',
        change: 'changed',
        coverage: 'mapped-not-run',
        caseIds: ['case-1'],
      },
    ]);
    expect(result.status).toBe('evaluated');
  });
  it('never drops schema property names', () => {
    expect(
      compare(
        doc({ properties: { description: { type: 'string' } } }),
        doc({ properties: { description: { type: 'number' } } })
      ).findings
    ).toHaveLength(1);
  });
  it('marks a moved operation and missing mapping separately', () => {
    const schema = { type: 'string' };
    expect(
      compare(doc(schema), doc(schema, '/new')).findings.every((f) => f.change === 'unknown')
    ).toBe(true);
    expect(compare(doc(schema), doc({}), '{}').findings[0]?.coverage).toBe('unknown');
  });
  it('does not follow external references and refuses recursive pointers', () => {
    const remote = compare(doc({}), doc({ $ref: 'https://example.invalid/private' }));
    expect(remote.findings[0]?.reason).toBe('unsupported-reference');
    expect(JSON.stringify(remote)).not.toContain('https:');
    const input = JSON.parse(doc({ $ref: '#/components/schemas/Loop' }));
    input.components = { schemas: { Loop: { $ref: '#/components/schemas/Loop' } } };
    expect(compare(doc({}), JSON.stringify(input)).findings[0]?.reason).toBe('recursive-reference');
  });
  it('reports malformed data without source excerpts', () => {
    expect(compare('invalid: {do not disclose', doc({}))).toMatchObject({
      status: 'not-verified',
      reason: 'invalid-input',
      findings: [],
    });
  });
});

describe('unsupported or literal OpenAPI impact inputs', () => {
  it.each(['const', 'enum', 'default'])(
    'compares %s object contents as literal data',
    (keyword) => {
      const literal = (name: string) => ({ description: name, nested: [$literal()] });
      const $literal = () => ({ $ref: 'not-a-schema-reference' });
      const value = (name: string) => (keyword === 'enum' ? [literal(name)] : literal(name));
      expect(
        compare(doc({ [keyword]: value('old') }), doc({ [keyword]: value('new') }))
      ).toMatchObject({
        status: 'evaluated',
        findings: [{ change: 'changed', coverage: 'mapped-not-run' }],
      });
    }
  );

  it.each([
    { query: { responses: { 200: {} } } },
    { parameters: { unexpected: true } },
    { description: 123 },
    { servers: [] },
  ])('refuses unsupported or malformed Path Item members: %j', (item) => {
    const unsupported = JSON.stringify({ openapi: '3.1.0', paths: { '/orders': item } });
    expect(compare(unsupported, unsupported)).toMatchObject({
      status: 'not-verified',
      reason: 'unsupported-structure',
    });
  });

  it('permits empty Path Items with valid metadata and extensions', () => {
    const empty = JSON.stringify({
      openapi: '3.1.0',
      paths: { '/orders': { description: 'staged path', parameters: [], 'x-note': 1 } },
    });
    expect(compare(empty, empty)).toMatchObject({ status: 'evaluated', findings: [] });
  });
});

const operation = { operationId: 'readOrders', responses: { 200: {} } };
const spec = (paths: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ openapi: '3.1.0', paths, ...extra });
const emptySpec = spec({});
const orders = (get: unknown) => spec({ '/orders': { get } });

describe('operation identity and mapping', () => {
  it('distinguishes an addition and removal and sorts distinct case IDs', () => {
    const mapping = '{"readOrders":["case-b","case-a","case-b"]}';
    const existing = orders(operation);
    for (const [before, after, change] of [
      [emptySpec, existing, 'added'],
      [existing, emptySpec, 'removed'],
    ] as const) {
      expect(compare(before, after, mapping)).toMatchObject({
        status: 'evaluated',
        findings: [
          {
            operation: 'GET /orders',
            change,
            coverage: 'mapped-not-run',
            caseIds: ['case-a', 'case-b'],
          },
        ],
      });
    }
  });

  it('reports a changed operation without an operationId as unmapped', () => {
    expect(compare(emptySpec, orders({ responses: {} }))).toMatchObject({
      status: 'evaluated',
      findings: [{ change: 'added', coverage: 'unknown', caseIds: [], reason: 'unmapped' }],
    });
  });

  it('does not assign cases to a renamed or duplicate operationId', () => {
    const before = orders(operation);
    const renamed = orders({ ...operation, operationId: 'listOrders' });
    const duplicated = spec({ '/orders': { get: operation }, '/other': { get: operation } });
    for (const after of [renamed, duplicated]) {
      expect(compare(before, after)).toMatchObject({
        status: 'not-verified',
        findings: [{ change: 'unknown', caseIds: [], reason: 'ambiguous-operation-identity' }],
      });
    }
  });
});

describe('invalid OpenAPI impact data', () => {
  it.each([
    '[]',
    '{"readOrders":"case-1"}',
    '{"readOrders":[]}',
    '{"readOrders":[1]}',
    '{"readOrders":["illegal id"]}',
  ])('refuses an invalid coverage map: %s', (mapping) => {
    expect(compare(emptySpec, orders(operation), mapping)).toMatchObject({
      status: 'not-verified',
      reason: 'invalid-input',
      findings: [],
    });
  });

  it.each([
    ['invalid-input', '[]'],
    ['invalid-input', spec({}, { paths: null })],
    ['unsupported-version', spec({}, { openapi: '2.0' })],
    ['unsupported-version', spec({}, { openapi: 3.1 })],
    ['unsupported-structure', spec({ orders: { get: operation } })],
    ['unsupported-structure', spec({ '/orders': [] })],
    ['unsupported-structure', spec({ '/orders': { $ref: '#/paths/~1other' } })],
    ['unsupported-structure', spec({ '/orders': { parameters: [null] } })],
    ['invalid-input', orders(null)],
  ])('reports %s before emitting findings for %s', (reason, input) => {
    expect(compare(input, emptySpec)).toMatchObject({
      status: 'not-verified',
      reason,
      findings: [],
    });
  });

  it.each([
    ['unsupported-structure', { ...operation, security: [] }],
    ['unsupported-structure', { ...operation, unknownMember: true }],
    ['invalid-input', { ...operation, responses: null }],
    ['invalid-input', { ...operation, parameters: {} }],
    ['invalid-input', { ...operation, parameters: [null] }],
    ['invalid-input', { ...operation, requestBody: 'missing' }],
    ['invalid-input', { ...operation, operationId: 'invalid id' }],
  ])('reports %s on the operation for %j', (reason, op) => {
    expect(compare(orders(op), orders(operation))).toMatchObject({
      status: 'not-verified',
      findings: [{ operation: 'GET /orders', change: 'unknown', caseIds: [], reason }],
    });
  });

  it('honors root-level server and security overrides rather than asserting coverage', () => {
    const before = orders(operation);
    for (const root of [{ servers: [] }, { security: [] }]) {
      expect(compare(before, spec({ '/orders': { get: operation } }, root))).toMatchObject({
        status: 'not-verified',
        findings: [{ change: 'unknown', caseIds: [], reason: 'unsupported-structure' }],
      });
    }
  });

  it('ignores OpenAPI vendor extensions at the paths and operation levels', () => {
    expect(
      compare(
        orders(operation),
        spec({
          'x-note': { source: 'fixture' },
          '/orders': { get: { ...operation, 'x-trace': 'fixture' } },
        })
      )
    ).toMatchObject({ status: 'evaluated', findings: [] });
  });
});

describe('reference resolution and input limits', () => {
  it('compares a resolved local pointer through an array and escaped property name', () => {
    const inline = doc({ type: 'string' });
    const ref = '#/components/schemas/group~1~0/oneOf/0';
    const withTarget = (type: string) =>
      JSON.stringify({
        ...JSON.parse(doc({ $ref: ref })),
        components: { schemas: { 'group/~': { oneOf: [{ type }] } } },
      });
    expect(compare(inline, withTarget('string'))).toMatchObject({
      status: 'evaluated',
      findings: [],
    });
    expect(compare(inline, withTarget('number'))).toMatchObject({
      status: 'evaluated',
      findings: [{ change: 'changed', coverage: 'mapped-not-run' }],
    });
  });

  it.each([
    [{ $ref: 7 }, 'unsupported-reference'],
    [{ $ref: '#/paths/%bad%' }, 'unsupported-reference'],
    [{ $ref: '#/paths/~2orders' }, 'unsupported-reference'],
    [{ $ref: '#/paths/absent' }, 'unsupported-reference'],
    [{ $ref: '#/openapi/0' }, 'unsupported-reference'],
    [{ $ref: '#/paths/%FF' }, 'invalid-input'],
    [{ $ref: '#/paths', type: 'string' }, 'unsupported-reference'],
  ])('reports an unverified operation for %j', (schema, reason) => {
    expect(compare(doc({}), doc(schema))).toMatchObject({
      status: 'not-verified',
      findings: [{ change: 'unknown', caseIds: [], reason }],
    });
  });

  it('rejects oversized input and mappings before parsing', () => {
    const oversized = ' '.repeat(IMPACT_MAX_BYTES + 1);
    for (const result of [
      compare(oversized, emptySpec),
      compare(emptySpec, emptySpec, oversized),
    ]) {
      expect(result).toMatchObject({ status: 'not-verified', reason: 'input-limit', findings: [] });
    }
  });

  it('returns no mapping for schemas that exceed expansion budgets', () => {
    let deep: unknown = {};
    for (let i = 0; i < 50; i++) deep = { items: deep };

    // Each source fixture fits the file limit; repeated references are what
    // make the canonical representation too expensive.
    const repeated = (count: number, value: unknown) =>
      JSON.stringify({
        ...JSON.parse(
          doc({
            allOf: Array.from({ length: count }, () => ({
              $ref: '#/components/schemas/Repeated',
            })),
          })
        ),
        components: { schemas: { Repeated: value } },
      });

    for (const input of [
      doc(deep),
      repeated(250, { enum: Array.from({ length: 100 }, () => 1) }),
      repeated(10, { const: 'a'.repeat(240_000) }),
    ]) {
      expect(input.length).toBeLessThan(IMPACT_MAX_BYTES);
      expect(compare(emptySpec, input)).toMatchObject({
        status: 'not-verified',
        findings: [{ change: 'unknown', caseIds: [], reason: 'input-limit' }],
      });
    }
  });
});
