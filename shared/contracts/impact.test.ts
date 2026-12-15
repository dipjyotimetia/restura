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
  it('ignores schema descriptions, but not property names', () => {
    expect(compare(doc({ description: 'old' }), doc({ description: 'new' })).findings).toEqual([]);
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
