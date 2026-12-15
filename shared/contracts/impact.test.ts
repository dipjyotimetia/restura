import { describe, expect, it } from 'vitest';
import { compareOpenApiImpact } from './impact';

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
