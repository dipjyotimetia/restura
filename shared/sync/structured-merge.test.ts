import { describe, expect, it } from 'vitest';
import { applyStructuredChoices, createStructuredMerge } from './structured-merge';

describe('createStructuredMerge', () => {
  it('automatically combines independent mapping changes', () => {
    const merge = createStructuredMerge(
      { http: { method: 'GET', url: '/users' }, info: { name: 'Users' } },
      { http: { method: 'POST', url: '/users' }, info: { name: 'Users' } },
      { http: { method: 'GET', url: '/v2/users' }, info: { name: 'Users' } }
    );

    expect(merge.conflicts).toEqual([]);
    expect(merge.result).toEqual({
      http: { method: 'POST', url: '/v2/users' },
      info: { name: 'Users' },
    });
  });

  it('treats unkeyed arrays as atomic conflicts and escapes JSON Pointer paths', () => {
    const merge = createStructuredMerge(
      { 'a/b': { '~tags': ['json'] } },
      { 'a/b': { '~tags': ['yaml'] } },
      { 'a/b': { '~tags': ['xml'] } }
    );

    expect(merge.conflicts).toEqual([
      {
        path: '/a~1b/~0tags',
        base: { present: true, value: ['json'] },
        local: { present: true, value: ['yaml'] },
        incoming: { present: true, value: ['xml'] },
      },
    ]);
    expect(merge.result).toEqual({ 'a/b': { '~tags': ['yaml'] } });
  });

  it('reports delete versus edit and applies an explicit incoming choice', () => {
    const merge = createStructuredMerge(
      { request: { auth: { type: 'bearer', token: '{{TOKEN}}' } } },
      { request: {} },
      { request: { auth: { type: 'bearer', token: '{{NEXT_TOKEN}}' } } }
    );

    expect(merge.conflicts.map((conflict) => conflict.path)).toEqual(['/request/auth']);
    expect(merge.conflicts[0]?.local).toEqual({ present: false });

    expect(applyStructuredChoices(merge, { '/request/auth': 'incoming' })).toEqual({
      request: { auth: { type: 'bearer', token: '{{NEXT_TOKEN}}' } },
    });
  });

  it('can resolve an add/add conflict by deleting the path', () => {
    const merge = createStructuredMerge(
      {},
      { docs: 'local documentation' },
      { docs: 'incoming documentation' }
    );

    expect(merge.conflicts[0]?.base).toEqual({ present: false });
    expect(applyStructuredChoices(merge, { '/docs': 'delete' })).toEqual({});
  });

  it('rejects missing and unknown conflict choices', () => {
    const merge = createStructuredMerge({ value: 1 }, { value: 2 }, { value: 3 });

    expect(() => applyStructuredChoices(merge, {})).toThrow(/choice.*\/value/i);
    expect(() =>
      applyStructuredChoices(merge, { '/value': 'local', '/unknown': 'incoming' })
    ).toThrow(/unknown conflict path/i);
  });

  it('applies base and local choices at root and nested paths', () => {
    const rootMerge = createStructuredMerge('base', 'local', 'incoming');
    expect(applyStructuredChoices(rootMerge, { '': 'base' })).toBe('base');
    expect(applyStructuredChoices(rootMerge, { '': 'local' })).toBe('local');
    expect(applyStructuredChoices(rootMerge, { '': 'delete' })).toBeUndefined();

    expect(
      applyStructuredChoices(
        {
          result: 'primitive',
          conflicts: [
            {
              path: '/field',
              base: { present: true, value: 'base' },
              local: { present: true, value: 'local' },
              incoming: { present: true, value: 'incoming' },
            },
          ],
        },
        { '/field': 'incoming' }
      )
    ).toEqual({ field: 'incoming' });

    expect(
      applyStructuredChoices(
        {
          result: { nested: 'replace me', removed: true },
          conflicts: [
            {
              path: '/nested/value',
              base: { present: true, value: 'base' },
              local: { present: true, value: 'local' },
              incoming: { present: true, value: 'incoming' },
            },
            {
              path: '/removed',
              base: { present: true, value: true },
              local: { present: true, value: true },
              incoming: { present: false },
            },
          ],
        },
        { '/nested/value': 'base', '/removed': 'incoming' }
      )
    ).toEqual({ nested: { value: 'base' } });
  });

  it('distinguishes array shape, primitive, and null-prototype mapping values', () => {
    expect(createStructuredMerge([1], [1, 2], { 0: 1 }).conflicts).toHaveLength(1);
    expect(createStructuredMerge([1], [1, 2], [1, 2, 3]).conflicts).toHaveLength(1);

    const base = Object.assign(Object.create(null) as Record<string, unknown>, {
      shared: 'base',
      localOnly: 'base',
      incomingOnly: 'base',
    });
    const local = Object.assign(Object.create(null) as Record<string, unknown>, base, {
      localOnly: 'local',
    });
    const incoming = Object.assign(Object.create(null) as Record<string, unknown>, base, {
      incomingOnly: 'incoming',
    });
    expect(createStructuredMerge(base, local, incoming)).toMatchObject({
      conflicts: [],
      result: { shared: 'base', localOnly: 'local', incomingOnly: 'incoming' },
    });
  });
});

describe('createStructuredMerge keyed arrays', () => {
  const h = (name: string, value: string) => ({ name, value });

  it('merges independent element edits of a name-keyed array', () => {
    const merge = createStructuredMerge(
      { headers: [h('accept', 'json'), h('x-a', '1')] },
      { headers: [h('accept', 'yaml'), h('x-a', '1')] },
      { headers: [h('accept', 'json'), h('x-a', '2')] }
    );
    expect(merge.conflicts).toEqual([]);
    expect(merge.result).toMatchInlineSnapshot(`
      {
        "headers": [
          {
            "name": "accept",
            "value": "yaml",
          },
          {
            "name": "x-a",
            "value": "2",
          },
        ],
      }
    `);
  });

  it('keeps local order and appends incoming additions', () => {
    const merge = createStructuredMerge(
      { params: [h('a', '1'), h('b', '2')] },
      { params: [h('b', '2'), h('a', '1'), h('local', 'L')] },
      { params: [h('a', '1'), h('b', '2'), h('remote', 'R')] }
    );
    expect(merge.conflicts).toEqual([]);
    expect(
      (merge.result as { params: Array<{ name: string }> }).params.map((p) => p.name)
    ).toMatchInlineSnapshot(`
        [
          "b",
          "a",
          "local",
          "remote",
        ]
      `);
  });

  it('applies a one-sided deletion when the other side did not edit the element', () => {
    const merge = createStructuredMerge(
      {
        variables: [
          { id: 'v1', value: 'a' },
          { id: 'v2', value: 'b' },
        ],
      },
      { variables: [{ id: 'v1', value: 'a' }] },
      {
        variables: [
          { id: 'v1', value: 'z' },
          { id: 'v2', value: 'b' },
        ],
      }
    );
    expect(merge.conflicts).toEqual([]);
    expect(merge.result).toEqual({ variables: [{ id: 'v1', value: 'z' }] });
  });

  it('reports a same-field edit as a per-element conflict and resolves it', () => {
    const merge = createStructuredMerge(
      { headers: [h('accept', 'json'), h('x-a', '1')] },
      { headers: [h('accept', 'yaml'), h('x-a', '1')] },
      { headers: [h('accept', 'xml'), h('x-a', '1')] }
    );
    expect(merge.conflicts.map((c) => c.path)).toMatchInlineSnapshot(`
      [
        "/headers/0/value",
      ]
    `);
    expect(applyStructuredChoices(merge, { '/headers/0/value': 'incoming' })).toEqual({
      headers: [h('accept', 'xml'), h('x-a', '1')],
    });
  });

  it('lets a delete choice remove an element edited locally but deleted incoming', () => {
    const merge = createStructuredMerge(
      { headers: [h('a', '1'), h('b', '1'), h('c', '1')] },
      { headers: [h('a', '2'), h('b', '2'), h('c', '1')] },
      { headers: [h('c', '1')] }
    );
    expect(merge.conflicts.map((c) => c.path)).toMatchInlineSnapshot(`
      [
        "/headers/0",
        "/headers/1",
      ]
    `);
    expect(
      applyStructuredChoices(merge, { '/headers/0': 'delete', '/headers/1': 'incoming' })
    ).toEqual({ headers: [h('c', '1')] });
  });

  it('falls back to a whole-array conflict when local deleted what incoming edited', () => {
    const merge = createStructuredMerge(
      { headers: [h('a', '1'), h('b', '1')] },
      { headers: [h('b', '1')] },
      { headers: [h('a', '2'), h('b', '1')] }
    );
    expect(merge.conflicts.map((c) => c.path)).toEqual(['/headers']);
    expect(merge.result).toEqual({ headers: [h('b', '1')] });
  });

  it('falls back to a whole-array conflict when incoming reorders and local edits', () => {
    const merge = createStructuredMerge(
      { headers: [h('a', '1'), h('b', '1'), h('c', '1')] },
      { headers: [h('a', '2'), h('b', '1'), h('c', '1')] },
      { headers: [h('c', '1'), h('b', '1'), h('a', '1')] }
    );
    expect(merge.conflicts.map((c) => c.path)).toMatchInlineSnapshot(`
      [
        "/headers",
      ]
    `);
  });

  it('keeps an incoming reorder that local already made', () => {
    const merge = createStructuredMerge(
      { headers: [h('a', '1'), h('b', '1')] },
      { headers: [h('b', '1'), h('a', '2')] },
      { headers: [h('b', '1'), h('a', '1'), h('c', '1')] }
    );
    expect(merge.conflicts).toEqual([]);
    expect(merge.result).toEqual({ headers: [h('b', '1'), h('a', '2'), h('c', '1')] });
  });

  it('falls back to a whole-array conflict when both sides rename the same row', () => {
    const merge = createStructuredMerge(
      { headers: [h('X-A', '1'), h('keep', '1')] },
      { headers: [h('X-B', '1'), h('keep', '1')] },
      { headers: [h('X-C', '1'), h('keep', '1')] }
    );
    expect(merge.conflicts.map((c) => c.path)).toMatchInlineSnapshot(`
      [
        "/headers",
      ]
    `);
  });

  it('treats arrays with duplicate keys as atomic', () => {
    const merge = createStructuredMerge(
      { headers: [h('a', '1')] },
      { headers: [h('a', '1'), h('a', '2')] },
      { headers: [h('a', '3')] }
    );
    expect(merge.conflicts.map((c) => c.path)).toEqual(['/headers']);
  });
});

describe('applyStructuredChoices pointer safety', () => {
  it('writes a __proto__ conflict as an own property without touching any prototype', () => {
    const base = JSON.parse('{"k":{"__proto__":{"polluted":"base"}}}');
    const local = JSON.parse('{"k":{"__proto__":{"polluted":"local"}}}');
    const incoming = JSON.parse('{"k":{"__proto__":{"polluted":"incoming"}}}');
    const merge = createStructuredMerge(base, local, incoming);
    expect(merge.conflicts.map((c) => c.path)).toMatchInlineSnapshot(`
      [
        "/k/__proto__/polluted",
      ]
    `);
    const resolved = applyStructuredChoices(merge, {
      '/k/__proto__/polluted': 'incoming',
    }) as { k: Record<string, unknown> };
    expect(Object.getPrototypeOf(resolved.k)).toBe(Object.prototype);
    expect(Object.hasOwn(resolved.k, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(JSON.stringify(resolved)).toMatchInlineSnapshot(
      `"{"k":{"__proto__":{"polluted":"incoming"}}}"`
    );
  });

  it('sets a __proto__ value deleted locally as data, not as the prototype', () => {
    const merge = createStructuredMerge(
      JSON.parse('{"k":{"__proto__":"base"}}'),
      JSON.parse('{"k":{}}'),
      JSON.parse('{"k":{"__proto__":{"polluted":true}}}')
    );
    expect(merge.conflicts.map((c) => c.path)).toEqual(['/k/__proto__']);
    const resolved = applyStructuredChoices(merge, { '/k/__proto__': 'incoming' }) as {
      k: Record<string, unknown>;
    };
    expect(Object.getPrototypeOf(resolved.k)).toBe(Object.prototype);
    expect((resolved.k as { polluted?: unknown }).polluted).toBeUndefined();
    expect(JSON.stringify(resolved)).toMatchInlineSnapshot(
      `"{"k":{"__proto__":{"polluted":true}}}"`
    );
  });
});
