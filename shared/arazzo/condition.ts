/**
 * Arazzo "simple" condition evaluator (spec §Criterion Object, Simple Conditions).
 *
 * Grammar: runtime expressions (with `.prop` / `[n]` accessors), literals
 * (`true`, `false`, `null`, numbers, single-quoted strings with `''` escape),
 * comparison operators, `!`, `&&`, `||` and parentheses. The source is
 * tokenised and parsed into a tree first, then resolved: no code is evaluated.
 */
import { type ArazzoRuntimeContext, evaluateRuntimeExpression } from './expression';

type Comparison = '==' | '!=' | '<' | '<=' | '>' | '>=';
type Token =
  | { kind: 'expr'; value: string }
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'op'; value: Comparison | '&&' | '||' | '!' }
  | { kind: 'paren'; value: '(' | ')' };

export type ConditionNode =
  | { kind: 'expr'; expression: string }
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'not'; operand: ConditionNode }
  | { kind: 'logical'; op: '&&' | '||'; left: ConditionNode; right: ConditionNode }
  | { kind: 'compare'; op: Comparison; left: ConditionNode; right: ConditionNode };

const MAX_CONDITION_LENGTH = 4096;
const MAX_DEPTH = 64;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    const space = /^\s+/.exec(rest);
    if (space) {
      index += space[0].length;
      continue;
    }
    const expression = /^\$[A-Za-z][^\s()=!<>&|]*/.exec(rest);
    if (expression) {
      tokens.push({ kind: 'expr', value: expression[0] });
      index += expression[0].length;
      continue;
    }
    if (rest.startsWith("'")) {
      let value = '';
      let cursor = 1;
      for (;;) {
        if (cursor >= rest.length) throw new Error('Unterminated string literal.');
        const char = rest[cursor];
        if (char === "'") {
          if (rest[cursor + 1] === "'") {
            value += "'";
            cursor += 2;
            continue;
          }
          cursor += 1;
          break;
        }
        value += char;
        cursor += 1;
      }
      tokens.push({ kind: 'literal', value });
      index += cursor;
      continue;
    }
    const number = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])/.exec(rest);
    if (number) {
      tokens.push({ kind: 'literal', value: Number(number[0]) });
      index += number[0].length;
      continue;
    }
    const keyword = /^(true|false|null)(?![\w$])/.exec(rest);
    if (keyword) {
      const word = keyword[1];
      tokens.push({ kind: 'literal', value: word === 'null' ? null : word === 'true' });
      index += keyword[0].length;
      continue;
    }
    const operator = /^(&&|\|\||==|!=|<=|>=|<|>|!)/.exec(rest);
    if (operator) {
      tokens.push({ kind: 'op', value: operator[1] as Extract<Token, { kind: 'op' }>['value'] });
      index += operator[0].length;
      continue;
    }
    if (rest[0] === '(' || rest[0] === ')') {
      tokens.push({ kind: 'paren', value: rest[0] });
      index += 1;
      continue;
    }
    throw new Error(`Unexpected token near '${rest.slice(0, 20)}'.`);
  }
  return tokens;
}

/** Parses a simple condition; throws with a readable message on syntax errors. */
export function parseSimpleCondition(source: string): ConditionNode {
  if (source.length > MAX_CONDITION_LENGTH) {
    throw new Error(`Condition is longer than ${MAX_CONDITION_LENGTH} characters.`);
  }
  const tokens = tokenize(source);
  if (tokens.length === 0) throw new Error('Condition is empty.');
  let position = 0;
  const peek = () => tokens[position];

  const parseOr = (depth: number): ConditionNode => {
    let left = parseAnd(depth);
    while (peek()?.kind === 'op' && peek()?.value === '||') {
      position += 1;
      left = { kind: 'logical', op: '||', left, right: parseAnd(depth) };
    }
    return left;
  };
  const parseAnd = (depth: number): ConditionNode => {
    let left = parseComparison(depth);
    while (peek()?.kind === 'op' && peek()?.value === '&&') {
      position += 1;
      left = { kind: 'logical', op: '&&', left, right: parseComparison(depth) };
    }
    return left;
  };
  const parseComparison = (depth: number): ConditionNode => {
    const left = parseUnary(depth);
    const next = peek();
    if (next?.kind === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(next.value)) {
      position += 1;
      return { kind: 'compare', op: next.value as Comparison, left, right: parseUnary(depth) };
    }
    return left;
  };
  const parseUnary = (depth: number): ConditionNode => {
    if (depth > MAX_DEPTH) throw new Error('Condition is nested too deeply.');
    const token = peek();
    if (!token) throw new Error('Condition ends unexpectedly.');
    if (token.kind === 'op' && token.value === '!') {
      position += 1;
      return { kind: 'not', operand: parseUnary(depth + 1) };
    }
    if (token.kind === 'paren' && token.value === '(') {
      position += 1;
      const inner = parseOr(depth + 1);
      const close = peek();
      if (close?.kind !== 'paren' || close.value !== ')') throw new Error("Missing ')'.");
      position += 1;
      return inner;
    }
    position += 1;
    if (token.kind === 'expr') return { kind: 'expr', expression: token.value };
    if (token.kind === 'literal') return { kind: 'literal', value: token.value };
    throw new Error(`Unexpected '${token.value}'.`);
  };

  const tree = parseOr(0);
  if (position !== tokens.length) {
    const extra = tokens[position];
    throw new Error(`Unexpected '${String(extra?.value)}' after the condition.`);
  }
  return tree;
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function compare(op: Comparison, rawLeft: unknown, rawRight: unknown): boolean {
  const left = rawLeft === undefined ? null : rawLeft;
  const right = rawRight === undefined ? null : rawRight;
  if (left === null || right === null) {
    if (op === '==') return left === right;
    if (op === '!=') return left !== right;
    return false;
  }
  if (typeof left === 'number' || typeof right === 'number') {
    const a = toNumber(left);
    const b = toNumber(right);
    if (a === undefined || b === undefined) return op === '!=';
    switch (op) {
      case '==':
        return a === b;
      case '!=':
        return a !== b;
      case '<':
        return a < b;
      case '<=':
        return a <= b;
      case '>':
        return a > b;
      case '>=':
        return a >= b;
    }
  }
  if (typeof left === 'object' || typeof right === 'object') {
    const equal = JSON.stringify(left) === JSON.stringify(right);
    return op === '==' ? equal : op === '!=' ? !equal : false;
  }
  // Strings and booleans: string comparison is case-insensitive (spec).
  const a = String(left).toLowerCase();
  const b = String(right).toLowerCase();
  switch (op) {
    case '==':
      return a === b;
    case '!=':
      return a !== b;
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    case '>=':
      return a >= b;
  }
}

function evaluateNode(node: ConditionNode, context: ArazzoRuntimeContext): unknown {
  switch (node.kind) {
    case 'expr':
      return evaluateRuntimeExpression(node.expression, context);
    case 'literal':
      return node.value;
    case 'not':
      return evaluateNode(node.operand, context) !== true;
    case 'logical':
      return node.op === '&&'
        ? evaluateNode(node.left, context) === true && evaluateNode(node.right, context) === true
        : evaluateNode(node.left, context) === true || evaluateNode(node.right, context) === true;
    case 'compare':
      return compare(node.op, evaluateNode(node.left, context), evaluateNode(node.right, context));
  }
}

/** Evaluates a simple condition; passes only when it resolves to `true`. */
export function evaluateSimpleCondition(source: string, context: ArazzoRuntimeContext): boolean {
  return evaluateNode(parseSimpleCondition(source), context) === true;
}
