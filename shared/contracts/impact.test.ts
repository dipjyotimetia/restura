import { describe, expect, it } from 'vitest';
import { compareOpenApiImpact, IMPACT_MAX_BYTES, impactExitCode } from './impact';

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
        operationId: 'readOrders',
        pointer: '#/paths/~1orders/get',
        change: 'changed',
        impact: 'potentially-breaking',
        changes: [
          {
            pointer: '/responses/200/content/application~1json/schema/type',
            impact: 'potentially-breaking',
          },
        ],
        coverage: 'mapped-not-run',
        mappingSource: 'operationId',
        caseIds: ['case-1'],
      },
    ]);
    expect(result.status).toBe('evaluated');
    expect(result.summary).toEqual({
      impacting: 1,
      docsOnly: 0,
      unknown: 0,
      mapped: 1,
      unmapped: 0,
      ambiguous: 0,
      staleMappings: 0,
    });
    expect(impactExitCode(result)).toBe(0);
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
    expect(compare(doc(schema), doc({}), '{}').findings[0]?.coverage).toBe('unmapped');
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
    { servers: {} },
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
      findings: [{ change: 'added', impact: 'non-breaking', coverage: 'unmapped', caseIds: [] }],
      summary: { impacting: 1, unmapped: 1 },
    });
  });

  it('does not assign cases to a moved or duplicate operationId', () => {
    const before = orders(operation);
    const moved = spec({ '/other': { get: operation } });
    const duplicated = spec({ '/orders': { get: operation }, '/other': { get: operation } });
    for (const after of [moved, duplicated]) {
      const result = compare(before, after);
      expect(result.status).toBe('not-verified');
      expect(
        result.findings.every(
          (f) => f.change === 'unknown' && f.reason === 'ambiguous-operation-identity'
        )
      ).toBe(true);
      expect(result.findings.flatMap((f) => f.caseIds)).toEqual([]);
    }
  });

  it('keeps an operationId rename on the same route as a non-breaking, unmapped change', () => {
    const result = compare(orders(operation), orders({ ...operation, operationId: 'listOrders' }));
    expect(result).toMatchObject({
      status: 'evaluated',
      findings: [
        {
          operationId: 'listOrders',
          change: 'changed',
          impact: 'non-breaking',
          changes: [{ pointer: '/operationId', impact: 'non-breaking' }],
          coverage: 'unmapped',
          caseIds: [],
        },
      ],
      staleMappings: ['readOrders'],
    });
    expect(impactExitCode(result)).toBe(1);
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
    ['unsupported-structure', { ...operation, callbacks: {} }],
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

describe('root-level servers, security and webhooks', () => {
  const schemes = { components: { securitySchemes: { key: { type: 'apiKey' } } } };
  const twoOperations = (root: Record<string, unknown>) =>
    spec(
      {
        '/orders': { get: operation },
        '/admin': { get: { ...operation, operationId: 'admin', security: [] } },
      },
      { ...schemes, ...root }
    );

  it('does not taint any operation when root sections are identical', () => {
    const root = {
      servers: [{ url: 'https://api.example.test' }],
      security: [{ key: [] }],
      webhooks: { orderShipped: { post: { responses: { 200: {} } } } },
    };
    const result = compare(twoOperations(root), twoOperations(root));
    expect(result).toMatchObject({ status: 'evaluated', findings: [] });
    expect(impactExitCode(result)).toBe(0);
  });

  it('applies a changed root security requirement only where no override exists', () => {
    const result = compare(twoOperations({}), twoOperations({ security: [{ key: [] }] }));
    expect(result).toMatchObject({
      status: 'evaluated',
      findings: [
        {
          operation: 'GET /orders',
          change: 'changed',
          impact: 'potentially-breaking',
          changes: [{ pointer: '/security', impact: 'potentially-breaking' }],
        },
      ],
    });
  });

  it('reaches operations through a changed security scheme definition', () => {
    const withScheme = (type: string) =>
      spec(
        { '/orders': { get: operation } },
        { security: [{ key: [] }], components: { securitySchemes: { key: { type } } } }
      );
    expect(compare(withScheme('apiKey'), withScheme('http')).findings).toMatchObject([
      { changes: [{ pointer: '/security/0/key/scheme/type' }] },
    ]);
  });

  it('lets Path Item servers override changed root servers', () => {
    const serversAt = (url: string) =>
      spec(
        {
          '/orders': { get: operation },
          '/pinned': { servers: [{ url: 'https://pinned.test' }], get: { responses: {} } },
        },
        { servers: [{ url }] }
      );
    expect(compare(serversAt('https://a.test'), serversAt('https://b.test'))).toMatchObject({
      findings: [{ operation: 'GET /orders', changes: [{ pointer: '/servers/0/url' }] }],
    });
  });

  it('reports changed webhooks as not verified instead of every operation', () => {
    const hooks = (status: number) =>
      spec(
        { '/orders': { get: operation } },
        { webhooks: { shipped: { post: { responses: { [status]: {} } } } } }
      );
    const result = compare(hooks(200), hooks(204));
    expect(result).toMatchObject({
      status: 'not-verified',
      summary: { unknown: 1, impacting: 0 },
      findings: [
        { operation: 'webhooks', change: 'unknown', reason: 'unsupported-structure', caseIds: [] },
      ],
    });
    expect(impactExitCode(result)).toBe(2);
  });

  it('refuses malformed root servers or security', () => {
    expect(compare(spec({}, { servers: {} }), emptySpec)).toMatchObject({
      status: 'not-verified',
      reason: 'invalid-input',
    });
    expect(compare(orders({ ...operation, security: [{ missing: [] }] }), emptySpec)).toMatchObject(
      { status: 'not-verified', findings: [{ reason: 'invalid-input' }] }
    );
  });
});

describe('coverage map counts, duplicates and stale keys', () => {
  it('counts unmapped impacting changes as a coverage gap, not a pass', () => {
    const result = compare(emptySpec, orders(operation), '{"other":["case-1"]}');
    expect(result).toMatchObject({
      status: 'evaluated',
      summary: { impacting: 1, mapped: 0, unmapped: 1, staleMappings: 1 },
      findings: [{ coverage: 'unmapped', caseIds: [] }],
      staleMappings: ['other'],
    });
    expect(impactExitCode(result)).toBe(1);
  });

  it('reports a stale key even when nothing changed', () => {
    const same = orders(operation);
    const result = compare(same, same, '{"readOrders":["case-1"],"GET /gone":["case-2"]}');
    expect(result).toMatchObject({ findings: [], staleMappings: ['GET /gone'] });
    expect(impactExitCode(result)).toBe(1);
  });

  it.each([
    '{"readOrders":["case-1"],"readOrders":["case-2"]}',
    '{"readOrders":["case-1"],"read\\u004frders":["case-2"]}',
    '{"GET /users/{id}":["case-1"],"get /users/{userId}":["case-2"]}',
  ])('refuses duplicate coverage map keys: %s', (mapping) => {
    expect(compare(emptySpec, orders(operation), mapping)).toMatchObject({
      status: 'not-verified',
      reason: 'duplicate-mapping-key',
      findings: [],
    });
  });

  it('does not mistake array values for duplicate keys', () => {
    const mapping = '{ "readOrders" : [ "readOrders", "readOrders" ] }';
    expect(compare(emptySpec, orders(operation), mapping)).toMatchObject({
      status: 'evaluated',
      findings: [{ coverage: 'mapped-not-run', caseIds: ['readOrders'] }],
    });
  });

  it('flags an operation mapped by both operationId and route as ambiguous', () => {
    const result = compare(
      emptySpec,
      orders(operation),
      '{"readOrders":["case-1"],"GET /orders":["case-2"]}'
    );
    expect(result).toMatchObject({
      summary: { ambiguous: 1 },
      findings: [{ coverage: 'ambiguous', caseIds: [], reason: 'ambiguous-mapping' }],
    });
    expect(impactExitCode(result)).toBe(1);
  });
});

describe('path normalisation and method-path fallback', () => {
  const users = (name: string, extra: Record<string, unknown> = {}) =>
    spec({
      [`/users/{${name}}`]: {
        get: {
          parameters: [{ name, in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: {} },
          ...extra,
        },
      },
    });

  it('treats a renamed path template parameter as the same, unchanged operation', () => {
    expect(compare(users('id'), users('userId'))).toMatchObject({
      status: 'evaluated',
      findings: [],
    });
  });

  it('maps an operation without operationId by method and normalised path', () => {
    const result = compare(
      users('id'),
      users('userId', { requestBody: { content: {} } }),
      '{"GET /users/{anything}":["users-read"]}'
    );
    expect(result).toMatchObject({
      status: 'evaluated',
      findings: [
        {
          operation: 'GET /users/{userId}',
          change: 'changed',
          coverage: 'mapped-not-run',
          mappingSource: 'method-path',
          caseIds: ['users-read'],
        },
      ],
      staleMappings: [],
    });
    expect(impactExitCode(result)).toBe(0);
  });

  it('refuses two templates that differ only in parameter names', () => {
    const both = spec({
      '/users/{id}': { get: { responses: {} } },
      '/users/{name}': { get: { responses: {} } },
    });
    expect(compare(emptySpec, both)).toMatchObject({
      status: 'not-verified',
      findings: [{ change: 'unknown', reason: 'ambiguous-operation-identity' }],
    });
  });
});

describe('change classification', () => {
  const withDocs = (text: string) =>
    orders({
      ...operation,
      summary: text,
      responses: {
        200: {
          description: text,
          content: {
            'application/json': {
              example: { note: text },
              schema: { type: 'object', properties: { description: { type: 'string' } } },
            },
          },
        },
      },
    });

  it('reports description, summary and example edits as docs-only, not impacting', () => {
    const result = compare(withDocs('old'), withDocs('new'), '{}');
    expect(result).toMatchObject({
      status: 'evaluated',
      summary: { impacting: 0, docsOnly: 1, unmapped: 0 },
      findings: [
        {
          change: 'changed',
          impact: 'docs-only',
          changes: [
            { pointer: '/responses/200/content/application~1json/example', impact: 'docs-only' },
            { pointer: '/responses/200/description', impact: 'docs-only' },
            { pointer: '/summary', impact: 'docs-only' },
          ],
        },
      ],
    });
    expect(impactExitCode(result)).toBe(0);
  });

  it('still treats a property named description as structure', () => {
    const typed = (type: string) =>
      orders({
        ...operation,
        responses: {
          200: {
            content: { 'application/json': { schema: { properties: { description: { type } } } } },
          },
        },
      });
    expect(compare(typed('string'), typed('number')).findings[0]?.impact).toBe(
      'potentially-breaking'
    );
  });

  it.each([
    [false, 'non-breaking'],
    [true, 'potentially-breaking'],
  ])('classifies an added query parameter with required=%s as %s', (required, impact) => {
    const param = { name: 'limit', in: 'query', required };
    expect(
      compare(orders(operation), orders({ ...operation, parameters: [param] })).findings
    ).toMatchObject([{ impact, changes: [{ pointer: '/parameters/query:limit', impact }] }]);
  });

  it('ignores parameter order and classifies added and removed operations', () => {
    const a = { name: 'a', in: 'query' };
    const b = { name: 'b', in: 'header' };
    expect(
      compare(
        orders({ ...operation, parameters: [a, b] }),
        orders({ ...operation, parameters: [b, a] })
      ).findings
    ).toEqual([]);
    expect(compare(emptySpec, orders(operation)).findings[0]?.impact).toBe('non-breaking');
    expect(compare(orders(operation), emptySpec).findings[0]?.impact).toBe('potentially-breaking');
  });

  it('caps the listed pointers and counts the rest', () => {
    const many = (type: string) =>
      doc({
        properties: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`p${i}`, { type }])),
      });
    const [finding] = compare(many('string'), many('number')).findings;
    expect(finding?.changes).toHaveLength(20);
    expect(finding?.changesOmitted).toBe(5);
  });
});
