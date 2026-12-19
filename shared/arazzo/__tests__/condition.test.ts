import { describe, expect, it } from 'vitest';
import { evaluateSimpleCondition, parseSimpleCondition } from '../condition';
import type { ArazzoRuntimeContext } from '../expression';

const context: ArazzoRuntimeContext = {
  statusCode: 200,
  inputs: {
    name: 'Ada',
    count: '5',
    blank: '',
    word: 'abc',
    obj: { a: 1 },
    same: { a: 1 },
    other: { a: 2 },
    flag: true,
  },
  outputs: {},
  steps: {},
  workflows: {},
  sourceDescriptions: {},
};

const run = (source: string) => evaluateSimpleCondition(source, context);

describe('parseSimpleCondition errors', () => {
  it.each([
    ['', 'Condition is empty.'],
    ['   ', 'Condition is empty.'],
    ['(true', "Missing ')'."],
    ['$statusCode ==', 'Condition ends unexpectedly.'],
    ['== 1', "Unexpected '=='."],
    [')', "Unexpected ')'."],
    ['1 2', "Unexpected '2' after the condition."],
    ['true )', "Unexpected ')' after the condition."],
    ["'open", 'Unterminated string literal.'],
    ['# 1', "Unexpected token near '# 1'."],
  ])('%j throws %s', (source, message) => {
    expect(() => parseSimpleCondition(source)).toThrow(message);
  });

  it('refuses conditions over the length limit', () => {
    expect(() => parseSimpleCondition(`$statusCode == ${'1'.repeat(4100)}`)).toThrow(
      'Condition is longer than 4096 characters.'
    );
  });

  it('refuses nesting deeper than the limit', () => {
    expect(() => parseSimpleCondition(`${'!'.repeat(70)}true`)).toThrow(
      'Condition is nested too deeply.'
    );
    expect(() => parseSimpleCondition(`${'('.repeat(70)}true${')'.repeat(70)}`)).toThrow(
      'Condition is nested too deeply.'
    );
    expect(parseSimpleCondition(`${'!'.repeat(10)}true`).kind).toBe('not');
  });
});

describe('parseSimpleCondition trees', () => {
  it('parses quoted strings with doubled quotes', () => {
    expect(parseSimpleCondition("'it''s'")).toEqual({ kind: 'literal', value: "it's" });
  });

  it('parses keywords, numbers and precedence', () => {
    expect(parseSimpleCondition('null || -1.5e2 < 0 && false')).toEqual({
      kind: 'logical',
      op: '||',
      left: { kind: 'literal', value: null },
      right: {
        kind: 'logical',
        op: '&&',
        left: {
          kind: 'compare',
          op: '<',
          left: { kind: 'literal', value: -150 },
          right: { kind: 'literal', value: 0 },
        },
        right: { kind: 'literal', value: false },
      },
    });
  });
});

describe('evaluateSimpleCondition', () => {
  it('evaluates logical operators', () => {
    expect(run('false || $statusCode == 200')).toBe(true);
    expect(run('false || false')).toBe(false);
    expect(run('true && false')).toBe(false);
    expect(run('!false')).toBe(true);
    expect(run('!$inputs.flag')).toBe(false);
  });

  it('only passes when the result is exactly true', () => {
    expect(run('$inputs.name')).toBe(false);
    expect(run('$inputs.flag')).toBe(true);
  });

  it('compares null and undefined on either side', () => {
    expect(run('$inputs.missing == null')).toBe(true);
    expect(run('null == $inputs.missing')).toBe(true);
    expect(run('1 == $inputs.missing')).toBe(false);
    expect(run('1 != $inputs.missing')).toBe(true);
    expect(run('$inputs.missing < 1')).toBe(false);
  });

  it.each([
    ['$inputs.count == 5', true],
    ['$inputs.count != 5', false],
    ['$inputs.count != 4', true],
    ['$inputs.count < 6', true],
    ['$inputs.count < 5', false],
    ['$inputs.count <= 5', true],
    ['$inputs.count <= 4', false],
    ['$inputs.count > 4', true],
    ['$inputs.count >= 6', false],
  ])('numeric %s is %s', (source, expected) => {
    expect(run(source)).toBe(expected);
  });

  it('treats non-numeric or non-finite operands as unequal', () => {
    expect(run('$inputs.word < 1')).toBe(false);
    expect(run('$inputs.word == 1')).toBe(false);
    expect(run('$inputs.word != 1')).toBe(true);
    expect(run('$inputs.blank == 0')).toBe(false);
    expect(run('1e999 == 1')).toBe(false);
    expect(run('1e999 != 1')).toBe(true);
    expect(run("'1e999' != 1")).toBe(true);
    expect(run('$inputs.flag == 1')).toBe(false);
  });

  it('compares objects structurally and only for equality', () => {
    expect(run('$inputs.obj == $inputs.same')).toBe(true);
    expect(run('$inputs.obj == $inputs.other')).toBe(false);
    expect(run('$inputs.obj != $inputs.other')).toBe(true);
    expect(run('$inputs.obj != $inputs.same')).toBe(false);
    expect(run('$inputs.obj < $inputs.other')).toBe(false);
    expect(run("$inputs.obj == 'x'")).toBe(false);
  });

  it.each([
    ["$inputs.name == 'ADA'", true],
    ["$inputs.name != 'ada'", false],
    ["$inputs.name != 'bob'", true],
    ["$inputs.name < 'bob'", true],
    ["$inputs.name <= 'ada'", true],
    ["$inputs.name <= 'aa'", false],
    ["$inputs.name > 'aa'", true],
    ["$inputs.name > 'b'", false],
    ["$inputs.name >= 'ada'", true],
    ["$inputs.name >= 'b'", false],
    ['$inputs.flag == true', true],
    ["$inputs.flag == 'TRUE'", true],
  ])('string/boolean %s is %s', (source, expected) => {
    expect(run(source)).toBe(expected);
  });
});
