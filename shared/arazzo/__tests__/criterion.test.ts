import { describe, expect, it } from 'vitest';
import {
  criterionType,
  evaluateCriteria,
  evaluateCriterion,
  MAX_REGEX_INPUT_LENGTH,
  regexProblem,
} from '../criterion';
import type { ArazzoRuntimeContext } from '../expression';

function ctx(overrides: Partial<ArazzoRuntimeContext> = {}): ArazzoRuntimeContext {
  return {
    statusCode: 200,
    response: { headers: { 'X-Id': 'ord-42' }, body: { state: 'SHIPPED', items: [1, 2] } },
    inputs: { pattern: '^SHIP' },
    outputs: {},
    steps: {},
    workflows: {},
    sourceDescriptions: {},
    ...overrides,
  };
}

describe('criterionType', () => {
  it('defaults to simple and reads string or expression-type objects', () => {
    expect(criterionType({ condition: '$statusCode == 200' })).toBe('simple');
    expect(criterionType({ condition: 'x', type: 'regex' })).toBe('regex');
    expect(
      criterionType({ condition: 'x', type: { type: 'jsonpath', version: 'rfc9535' } } as never)
    ).toBe('jsonpath');
  });
});

describe('regexProblem', () => {
  it('reports a trailing backslash as an invalid regex', () => {
    expect(regexProblem('abc\\')).toMatch(/^Invalid regex: /);
  });

  it('skips escaped characters inside a character class', () => {
    expect(regexProblem(['[\\]', 'a]+'].join(''))).toBeUndefined();
    expect(regexProblem(['[\\]', '(]x'].join(''))).toBeUndefined();
  });

  it('refuses patterns over the length limit', () => {
    expect(regexProblem('a'.repeat(600))).toMatch(/longer than 512/);
  });
});

describe('evaluateCriterion: regex', () => {
  it('matches a string context directly', () => {
    expect(
      evaluateCriterion(
        { context: '$response.header.x-id', condition: '^ord-\\d+$', type: 'regex' },
        ctx()
      )
    ).toEqual({ passed: true });
  });

  it('matches against the JSON form of an object context', () => {
    expect(
      evaluateCriterion(
        { context: '$response.body', condition: '"state":"SHIPPED"', type: 'regex' },
        ctx()
      )
    ).toEqual({ passed: true });
  });

  it('matches against the string form of a number context', () => {
    expect(
      evaluateCriterion({ context: '$statusCode', condition: '^2\\d\\d$', type: 'regex' }, ctx())
    ).toEqual({ passed: true });
    expect(
      evaluateCriterion({ context: '$statusCode', condition: '^4', type: 'regex' }, ctx())
    ).toEqual({ passed: false });
  });

  it('interpolates the pattern before matching', () => {
    expect(
      evaluateCriterion(
        { context: '$response.body#/state', condition: '{$inputs.pattern}', type: 'regex' },
        ctx()
      )
    ).toEqual({ passed: true });
  });

  it('fails without a context expression', () => {
    expect(evaluateCriterion({ condition: '^a', type: 'regex' }, ctx())).toEqual({
      passed: false,
      error: 'A regex criterion needs a context expression.',
    });
  });

  it('fails on an unsafe pattern', () => {
    const result = evaluateCriterion(
      { context: '$response.body#/state', condition: ['(a', '+)+'].join(''), type: 'regex' },
      ctx()
    );
    expect(result.passed).toBe(false);
    expect(result.error).toMatch(/backtrack catastrophically/);
  });

  it('fails when the context is null or absent', () => {
    expect(
      evaluateCriterion(
        { context: '$response.body#/missing', condition: 'a', type: 'regex' },
        ctx()
      )
    ).toEqual({ passed: false, error: 'Regex context is null.' });
  });

  it('refuses context text over the input limit', () => {
    const big = 'a'.repeat(MAX_REGEX_INPUT_LENGTH + 1);
    expect(
      evaluateCriterion(
        { context: '$response.body', condition: 'a', type: 'regex' },
        ctx({ response: { headers: {}, body: big } })
      )
    ).toEqual({ passed: false, error: 'Regex context is too large to match safely.' });
  });
});

describe('evaluateCriterion: jsonpath and errors', () => {
  it('fails when the jsonpath context is null', () => {
    expect(
      evaluateCriterion(
        { context: '$response.body#/nothing', condition: '$.a', type: 'jsonpath' },
        ctx()
      )
    ).toEqual({ passed: false, error: 'JSONPath context is null.' });
  });

  it('passes when the query matches', () => {
    expect(
      evaluateCriterion(
        { context: '$response.body', condition: '$.items[?(@ > 1)]', type: 'jsonpath' },
        ctx()
      ).passed
    ).toBe(true);
    expect(
      evaluateCriterion(
        { context: '$response.body', condition: '$.items[?(@ > 5)]', type: 'jsonpath' },
        ctx()
      ).passed
    ).toBe(false);
  });

  it('returns the message of a thrown Error', () => {
    const result = evaluateCriterion({ condition: '$statusCode ==' }, ctx());
    expect(result).toEqual({ passed: false, error: 'Condition ends unexpectedly.' });
  });

  it('stringifies a thrown non-Error value', () => {
    const context = ctx();
    Object.defineProperty(context, 'inputs', {
      get() {
        throw 'inputs unavailable';
      },
    });
    expect(evaluateCriterion({ condition: '$inputs.x == 1' }, context)).toEqual({
      passed: false,
      error: 'inputs unavailable',
    });
  });

  it('reports unsupported types', () => {
    expect(
      evaluateCriterion({ context: '$response.body', condition: '/a', type: 'xpath' }, ctx())
    ).toEqual({ passed: false, error: "Criterion type 'xpath' is not supported." });
  });
});

describe('evaluateCriteria', () => {
  it('passes with no criteria', () => {
    expect(evaluateCriteria(undefined, ctx())).toEqual({ passed: true });
    expect(evaluateCriteria([], ctx())).toEqual({ passed: true });
  });

  it('prefixes an evaluation error with the condition', () => {
    expect(evaluateCriteria([{ condition: '^a', type: 'regex' }], ctx())).toEqual({
      passed: false,
      error: '^a: A regex criterion needs a context expression.',
    });
  });

  it('reports the first unmet criterion', () => {
    expect(
      evaluateCriteria(
        [{ condition: '$statusCode == 200' }, { condition: '$statusCode == 201' }],
        ctx()
      )
    ).toEqual({ passed: false, error: 'Criterion not met: $statusCode == 201' });
  });
});
