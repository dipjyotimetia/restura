import { describe, expect, it } from 'vitest';
import {
  type ArazzoRuntimeContext,
  evaluateRuntimeExpression,
  evaluateSelector,
  interpolateExpressions,
  queryJsonPath,
  resolveJsonPointer,
  stringifyEmbedded,
} from '../expression';

const base: ArazzoRuntimeContext = {
  url: 'https://api.test/x',
  method: 'POST',
  statusCode: 201,
  response: {
    headers: { 'X-Trace': 't-1' },
    body: { items: [{ id: 1 }, { id: 2 }], nested: '{"deep":true}', none: null },
  },
  inputs: { name: 'ada', nothing: null },
  outputs: {},
  steps: { login: { outputs: { token: 'abc' } } },
  workflows: { buy: { inputs: { pet: 5 } } },
  sourceDescriptions: { petstore: { name: 'petstore', url: 'https://api.test/openapi.yaml' } },
  components: { inputs: { pet: { type: 'object' } } },
};

const evaluate = (expression: string, context: ArazzoRuntimeContext = base) =>
  evaluateRuntimeExpression(expression, context);

describe('resolveJsonPointer', () => {
  it('returns the whole (parsed) value for an empty pointer', () => {
    expect(resolveJsonPointer('{"a":1}', '')).toEqual({ a: 1 });
    expect(resolveJsonPointer('plain', '')).toBe('plain');
  });

  it('parses JSON arrays held as strings and validates array indexes', () => {
    expect(resolveJsonPointer('[10, 20]', '/1')).toBe(20);
    expect(resolveJsonPointer([10, 20], '/x')).toBeUndefined();
    expect(resolveJsonPointer([10, 20], '/01')).toBeUndefined();
    expect(resolveJsonPointer([10, 20], '/-1')).toBeUndefined();
  });

  it('keeps invalid JSON and non-JSON strings as strings', () => {
    expect(resolveJsonPointer('{broken', '')).toBe('{broken');
    expect(resolveJsonPointer('{broken', '/a')).toBeUndefined();
    expect(resolveJsonPointer('hello', '/0')).toBeUndefined();
  });

  it('rejects pointers without a leading slash', () => {
    expect(resolveJsonPointer({ a: 1 }, 'a')).toBeUndefined();
  });
});

describe('evaluateRuntimeExpression edge cases', () => {
  it('returns the response body for an empty fragment', () => {
    expect(evaluate('$response.body#')).toEqual(base.response?.body);
  });

  it('rejects scalar roots with a tail', () => {
    expect(evaluate('$url.host')).toBeUndefined();
    expect(evaluate('$method#x')).toBeUndefined();
    expect(evaluate('$statusCode.x')).toBeUndefined();
  });

  it('rejects named roots not followed by a dot', () => {
    expect(evaluate('$inputs#/name')).toBeUndefined();
    expect(evaluate('$nothing.here')).toBeUndefined();
  });

  it('returns undefined when the request or message is absent', () => {
    expect(evaluate('$request.body')).toBeUndefined();
    expect(evaluate('$message.payload')).toBeUndefined();
  });

  it('returns undefined for headers when the container has none', () => {
    const context = { ...base, response: { body: {} } as never };
    expect(evaluate('$response.header.x-trace', context)).toBeUndefined();
    expect(evaluate('$response.header.X-TRACE')).toBe('t-1');
    expect(evaluate('$response.header.missing')).toBeUndefined();
  });

  it('applies bracket accessors directly after body', () => {
    const context = { ...base, response: { headers: {}, body: ['first', 'second'] } };
    expect(evaluate('$response.body[1]', context)).toBe('second');
  });

  it('parses JSON strings while applying accessors', () => {
    expect(evaluate('$response.body.nested.deep')).toBe(true);
  });

  it('rejects malformed accessor chains', () => {
    expect(evaluate('$response.body.items..id')).toBeUndefined();
    expect(evaluate('$response.body.items[x]')).toBeUndefined();
    expect(evaluate('$response.body.items[0].missing')).toBeUndefined();
    expect(evaluate('$response.bodyx')).toBeUndefined();
    expect(evaluate('$response.status')).toBeUndefined();
  });

  it('reads step outputs and rejects malformed step expressions', () => {
    expect(evaluate('$steps.login.outputs.token')).toBe('abc');
    expect(evaluate('$steps.login.token')).toBeUndefined();
    expect(evaluate('$steps.unknown.outputs.token')).toBeUndefined();
  });

  it('reads workflow inputs and rejects malformed workflow expressions', () => {
    expect(evaluate('$workflows.buy.inputs.pet')).toBe(5);
    expect(evaluate('$workflows.buy.outputs.pet')).toBeUndefined();
    expect(evaluate('$workflows.buy.steps.x')).toBeUndefined();
    expect(evaluate('$workflows.missing.inputs.pet')).toBeUndefined();
  });

  it('reads source description fields and refuses inherited keys', () => {
    expect(evaluate('$sourceDescriptions.petstore.url')).toBe('https://api.test/openapi.yaml');
    expect(evaluate('$sourceDescriptions.petstore')).toBeUndefined();
    expect(evaluate('$sourceDescriptions.other.url')).toBeUndefined();
    expect(evaluate('$sourceDescriptions.petstore.toString')).toBeUndefined();
    expect(evaluate('$sourceDescriptions.petstore.type')).toBeUndefined();
  });

  it('reads components and rejects unknown groups or missing maps', () => {
    expect(evaluate('$components.inputs.pet')).toEqual({ type: 'object' });
    expect(evaluate('$components.schemas.pet')).toBeUndefined();
    expect(evaluate('$components.parameters.page')).toBeUndefined();
    expect(evaluate('$components.inputs.pet', { ...base, components: undefined })).toBeUndefined();
  });
});

describe('embedding', () => {
  it('stringifies each value type', () => {
    expect(stringifyEmbedded(undefined)).toBe('');
    expect(stringifyEmbedded(null)).toBe('null');
    expect(stringifyEmbedded('s')).toBe('s');
    expect(stringifyEmbedded({ a: 1 })).toBe('{"a":1}');
    expect(stringifyEmbedded(3)).toBe('3');
  });

  it('interpolates missing and null values and keeps non-expressions', () => {
    expect(interpolateExpressions('a={$inputs.missing};b={$inputs.nothing}', base)).toBe(
      'a=;b=null'
    );
    expect(interpolateExpressions('keep {$foo} and {$inputs.name}', base)).toBe(
      'keep {$foo} and ada'
    );
  });
});

describe('queryJsonPath and evaluateSelector', () => {
  it('returns no matches for scalar and null values', () => {
    expect(queryJsonPath('text', '$')).toEqual([]);
    expect(queryJsonPath(null, '$')).toEqual([]);
    expect(queryJsonPath(7, '$')).toEqual([]);
    expect(queryJsonPath('{"a":[1]}', '$.a[0]')).toEqual([1]);
  });

  it('unwraps one match, returns undefined for none and an array for many', () => {
    const select = (selector: string) =>
      evaluateSelector({ context: '$response.body', selector, type: 'jsonpath' }, base);
    expect(select('$.items[0].id')).toBe(1);
    expect(select('$.items[5].id')).toBeUndefined();
    expect(select('$.items[*].id')).toEqual([1, 2]);
  });

  it('resolves JSON Pointer selectors', () => {
    expect(
      evaluateSelector(
        { context: '$response.body', selector: '/items/1/id', type: { type: 'jsonpointer' } },
        base
      )
    ).toBe(2);
  });

  it('throws for unsupported or unknown selector types', () => {
    expect(() =>
      evaluateSelector({ context: '$response.body', selector: '/a', type: 'xpath' }, base)
    ).toThrow("Selector type 'xpath' is not supported.");
    expect(() =>
      evaluateSelector({ context: '$response.body', selector: '/a', type: 42 }, base)
    ).toThrow("Selector type 'unknown' is not supported.");
  });
});
