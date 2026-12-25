import { describe, expect, it } from 'vitest';
import type { ArazzoDocument, ArazzoWorkflow } from '../document';
import {
  effectiveActions,
  effectiveParameters,
  resolveAction,
  resolveInputsSchema,
  resolveParameter,
  withInputDefaults,
} from '../references';

function documentWith(components: ArazzoDocument['components']): ArazzoDocument {
  return {
    arazzo: '1.1.0',
    info: { title: 't', version: '1' },
    sourceDescriptions: [],
    workflows: [],
    ...(components ? { components } : {}),
  };
}

const DOC = documentWith({
  inputs: {
    pet: { type: 'object', properties: { id: { $ref: '#/components/inputs/id' } } },
    id: { type: 'integer' },
    scalar: 'not-a-schema',
  },
  parameters: {
    page: { name: 'page', in: 'query', value: 1 },
    odd: 'oops' as never,
  },
  successActions: { done: { name: 'done', type: 'end' } },
  failureActions: { retry: { name: 'retry', type: 'retry', retryLimit: 2 } },
});

describe('resolveParameter', () => {
  it('returns inline parameters unchanged', () => {
    const inline = { name: 'x', in: 'header', value: 'v' };
    expect(resolveParameter(inline, DOC)).toBe(inline);
  });

  it('resolves a reusable and applies a value override only when given', () => {
    expect(resolveParameter({ reference: '$components.parameters.page' }, DOC)).toEqual({
      name: 'page',
      in: 'query',
      value: 1,
    });
    expect(resolveParameter({ reference: '$components.parameters.page', value: 5 }, DOC)).toEqual({
      name: 'page',
      in: 'query',
      value: 5,
    });
  });

  it('returns undefined for a wrong group, missing name, non-object entry or no components', () => {
    expect(resolveParameter({ reference: '$components.successActions.done' }, DOC)).toBeUndefined();
    expect(resolveParameter({ reference: '$components.parameters.ghost' }, DOC)).toBeUndefined();
    expect(resolveParameter({ reference: '$components.parameters.odd' }, DOC)).toBeUndefined();
    expect(resolveParameter({ reference: '$components.parameters.toString' }, DOC)).toBeUndefined();
    expect(
      resolveParameter({ reference: '$components.parameters.page' }, documentWith(undefined))
    ).toBeUndefined();
  });
});

describe('resolveAction', () => {
  it('returns inline actions and resolves reusable ones from the right group', () => {
    const inline = { name: 'go', type: 'goto', stepId: 'a' };
    expect(resolveAction(inline, DOC, 'successActions')).toBe(inline);
    expect(
      resolveAction({ reference: '$components.successActions.done' }, DOC, 'successActions')
    ).toEqual({
      name: 'done',
      type: 'end',
    });
    expect(
      resolveAction({ reference: '$components.successActions.done' }, DOC, 'failureActions')
    ).toBeUndefined();
  });
});

describe('effective parameters and actions', () => {
  it('lets step parameters override workflow parameters by in+name and drops unresolved ones', () => {
    const workflow: ArazzoWorkflow = {
      workflowId: 'w',
      steps: [],
      parameters: [
        { reference: '$components.parameters.page' },
        { name: 'token', value: 'w' },
        { reference: '$components.parameters.ghost' },
      ],
    };
    const result = effectiveParameters(DOC, workflow, [{ name: 'page', in: 'query', value: 9 }]);
    expect(result).toEqual([
      { name: 'page', in: 'query', value: 9 },
      { name: 'token', value: 'w' },
    ]);
    expect(effectiveParameters(DOC, { workflowId: 'w', steps: [] }, undefined)).toEqual([]);
  });

  it('lets step actions override workflow actions by name', () => {
    const result = effectiveActions(
      DOC,
      [{ reference: '$components.failureActions.retry' }, { name: 'other', type: 'end' }],
      [{ name: 'retry', type: 'end' }],
      'failureActions'
    );
    expect(result).toEqual([
      { name: 'retry', type: 'end' },
      { name: 'other', type: 'end' },
    ]);
    expect(effectiveActions(DOC, undefined, undefined, 'successActions')).toEqual([]);
  });
});

describe('resolveInputsSchema', () => {
  it('inlines nested local refs and keeps sibling keywords', () => {
    const result = resolveInputsSchema(DOC, {
      $ref: '#/components/inputs/pet',
      description: 'A pet',
    });
    expect(result).toEqual({
      schema: {
        type: 'object',
        properties: { id: { type: 'integer' } },
        description: 'A pet',
      },
      missing: [],
      external: [],
    });
  });

  it('walks arrays, reports missing and external refs', () => {
    const result = resolveInputsSchema(DOC, {
      anyOf: [{ $ref: '#/components/inputs/ghost' }, { $ref: 'https://example.com/s.json' }, 3],
    });
    expect(result.schema).toEqual({ anyOf: [{}, { $ref: 'https://example.com/s.json' }, 3] });
    expect(result.missing).toEqual(['#/components/inputs/ghost']);
    expect(result.external).toEqual(['https://example.com/s.json']);
  });

  it('returns a non-object ref target as is, dropping siblings', () => {
    const result = resolveInputsSchema(DOC, { $ref: '#/components/inputs/scalar', title: 'x' });
    expect(result.schema).toBe('not-a-schema');
  });

  it('stops descending past the depth limit', () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 40; i += 1) deep = { child: deep };
    const { schema } = resolveInputsSchema(DOC, deep);
    let node = schema as Record<string, unknown>;
    let depth = 0;
    while (node && typeof node === 'object' && 'child' in node) {
      node = node.child as Record<string, unknown>;
      depth += 1;
    }
    expect(depth).toBe(40);
    expect(node).toEqual({ leaf: true });
  });
});

describe('withInputDefaults', () => {
  const schema = {
    allOf: [{ properties: { part: { default: null } } }],
    properties: {
      tag: { default: 'a b' },
      list: { default: ['x'] },
      plain: { type: 'string' },
      nested: { properties: { size: { default: 5 } }, default: { all: true } },
    },
  };

  it('fills in what was not given, at any depth', () => {
    expect(withInputDefaults(schema, { list: undefined, nested: { a: 1 } })).toEqual({
      tag: 'a b',
      list: ['x'],
      nested: { a: 1, size: 5 },
      part: null,
    });
    expect(withInputDefaults(schema, {}).nested).toEqual({ all: true });
  });

  it('keeps what was given, and copies a default', () => {
    expect(withInputDefaults(schema, { tag: '', part: 1 })).toMatchObject({ tag: '', part: 1 });
    expect(withInputDefaults(schema, {}).list).not.toBe(schema.properties.list.default);
    expect(withInputDefaults(true, { a: 1 })).toEqual({ a: 1 });
  });
});
