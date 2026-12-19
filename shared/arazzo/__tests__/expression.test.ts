import { describe, expect, it } from 'vitest';
import { evaluateSimpleCondition, parseSimpleCondition } from '../condition';
import { evaluateCriterion, regexProblem } from '../criterion';
import {
  type ArazzoRuntimeContext,
  evaluateRuntimeExpression,
  interpolateExpressions,
  resolveArazzoValue,
  resolveJsonPointer,
} from '../expression';

const context: ArazzoRuntimeContext = {
  url: 'https://api.test/pets?status=available',
  method: 'GET',
  statusCode: 200,
  request: {
    headers: { Accept: 'application/json' },
    query: { status: 'available' },
    path: { id: '7' },
    body: { user: { uuid: 'u-1' } },
  },
  response: {
    headers: { 'X-Rate-Limit': '10', 'Content-Type': 'application/json' },
    body: {
      count: 3,
      status: 'OK',
      items: [{ id: 11, 'a/b': 'slash', 'c~d': 'tilde' }],
      data: null,
    },
  },
  message: { headers: { requestId: 'r-1' }, payload: { orderId: 'o-9', status: 'confirmed' } },
  inputs: {
    username: 'ada',
    productDetails: { productId: 'p-1', quantity: 2 },
    'dotted.key': 'exact',
  },
  outputs: { workflow_order_id: 42 },
  steps: { login: { outputs: { token: 'abc', pets: [{ id: 1 }] } } },
  workflows: { buy: { inputs: { pet: 5 }, outputs: { order: { name: 'rex' } } } },
  sourceDescriptions: {
    petstore: { name: 'petstore', url: 'https://api.test/openapi.yaml', type: 'openapi' },
  },
  components: { parameters: { page: { name: 'page', in: 'query', value: 1 } } },
  self: 'https://example.test/flows.arazzo.yaml',
};

describe('runtime expressions', () => {
  it.each([
    ['$url', context.url],
    ['$method', 'GET'],
    ['$statusCode', 200],
    ['$self', context.self],
    ['$request.header.accept', 'application/json'],
    ['$request.query.status', 'available'],
    ['$request.path.id', '7'],
    ['$request.body#/user/uuid', 'u-1'],
    ['$response.header.x-rate-limit', '10'],
    ['$response.body#/items/0/id', 11],
    ['$response.body#/items/0/a~1b', 'slash'],
    ['$response.body#/items/0/c~0d', 'tilde'],
    ['$response.body.count', 3],
    ['$response.body.items[0].id', 11],
    ['$message.header.requestId', 'r-1'],
    ['$message.payload#/orderId', 'o-9'],
    ['$message.payload.status', 'confirmed'],
    ['$inputs.username', 'ada'],
    ['$inputs.productDetails.productId', 'p-1'],
    ['$inputs.dotted.key', 'exact'],
    ['$outputs.workflow_order_id', 42],
    ['$steps.login.outputs.token', 'abc'],
    ['$steps.login.outputs.pets#/0/id', 1],
    ['$workflows.buy.inputs.pet', 5],
    ['$workflows.buy.outputs.order#/name', 'rex'],
    ['$sourceDescriptions.petstore.url', 'https://api.test/openapi.yaml'],
    ['$components.parameters.page', { name: 'page', in: 'query', value: 1 }],
  ])('%s', (expression, expected) => {
    expect(evaluateRuntimeExpression(expression, context)).toEqual(expected);
  });

  it('returns undefined for absent or malformed references', () => {
    expect(evaluateRuntimeExpression('$steps.missing.outputs.x', context)).toBeUndefined();
    expect(evaluateRuntimeExpression('$response.body#/items/9', context)).toBeUndefined();
    expect(evaluateRuntimeExpression('$nope', context)).toBeUndefined();
    expect(evaluateRuntimeExpression('$response.body#/__proto__', context)).toBeUndefined();
    expect(resolveJsonPointer({ a: 1 }, 'a')).toBeUndefined();
  });

  it('embeds expressions in strings, serialising structures as JSON', () => {
    expect(
      interpolateExpressions('https://{$inputs.username}/x/{$steps.login.outputs.token}', context)
    ).toBe('https://ada/x/abc');
    expect(interpolateExpressions('pets={$steps.login.outputs.pets}', context)).toBe(
      'pets=[{"id":1}]'
    );
  });

  it('resolves value trees and Selector Objects', () => {
    expect(
      resolveArazzoValue(
        {
          user: '$inputs.username',
          literal: 'placed',
          nested: ['$statusCode', '{$inputs.username}!'],
          picked: { context: '$response.body', selector: '$.items[0].id', type: 'jsonpath' },
          pointer: { context: '$response.body', selector: '/status', type: 'jsonpointer' },
        },
        context
      )
    ).toEqual({ user: 'ada', literal: 'placed', nested: [200, 'ada!'], picked: 11, pointer: 'OK' });
  });
});

describe('simple conditions', () => {
  it.each([
    ['$statusCode == 200', true],
    ['$statusCode == 200 && $response.body.data != null', false],
    ['$statusCode == 200 || $statusCode == 201', true],
    ["$response.body.status == 'ok'", true],
    ['$response.body.count > 2', true],
    ['$response.header.X-Rate-Limit >= 10', true],
    ['$response.body.data == null', true],
    ['$response.body#/items/0/id == 11', true],
    ['!($statusCode == 404)', true],
    ["'it''s' == 'IT''S'", true],
    ['$response.body.missing == null', true],
    ['$response.body.missing > 1', false],
    ['$response.body.status', false],
  ])('%s → %s', (condition, expected) => {
    expect(evaluateSimpleCondition(condition, context)).toBe(expected);
  });

  it('reports syntax errors', () => {
    expect(() => parseSimpleCondition('$statusCode ==')).toThrow();
    expect(() => parseSimpleCondition('($statusCode == 200')).toThrow(/Missing '\)'/);
    expect(() => parseSimpleCondition('status == 200')).toThrow(/Unexpected token/);
    expect(() => parseSimpleCondition("'open")).toThrow(/Unterminated/);
  });
});

describe('criteria', () => {
  it('evaluates regex criteria on the context', () => {
    expect(
      evaluateCriterion({ context: '$statusCode', condition: '^2\\d{2}$', type: 'regex' }, context)
        .passed
    ).toBe(true);
    expect(
      evaluateCriterion(
        { context: '$response.body.missing', condition: '.*', type: 'regex' },
        context
      ).passed
    ).toBe(false);
  });

  it('rejects catastrophic and invalid regex patterns', () => {
    expect(regexProblem(['(a', '+)+$'].join(''))).toMatch(/backtrack catastrophically/);
    expect(regexProblem('(')).toMatch(/Invalid regex/);
    expect(regexProblem('x'.repeat(600))).toMatch(/longer than/);
  });

  it('evaluates JSONPath criteria as non-empty node lists, with embedded expressions', () => {
    expect(
      evaluateCriterion(
        { context: '$response.body', condition: '$.items[*]', type: 'jsonpath' },
        context
      ).passed
    ).toBe(true);
    expect(
      evaluateCriterion(
        {
          context: '$response.body',
          condition: '$.items[?(@.id == {$response.body.count})]',
          type: 'jsonpath',
        },
        context
      ).passed
    ).toBe(false);
    expect(
      evaluateCriterion(
        {
          context: '$response.body',
          condition: '$.items[?(@.id == 11)]',
          type: { type: 'jsonpath', version: 'rfc9535' },
        },
        context
      ).passed
    ).toBe(true);
  });

  it('fails RFC 9535 function extensions and XPath with a reason', () => {
    const fn = evaluateCriterion(
      { context: '$response.body', condition: '$[?count(@.items) > 0]', type: 'jsonpath' },
      context
    );
    expect(fn).toMatchObject({
      passed: false,
      error: expect.stringMatching(/function extensions/),
    });
    const xpath = evaluateCriterion(
      { context: '$response.body', condition: '/a', type: 'xpath' },
      context
    );
    expect(xpath).toMatchObject({ passed: false, error: expect.stringMatching(/not supported/) });
  });
});
