/**
 * Arazzo Criterion Object evaluation: simple, regex and jsonpath. XPath is
 * reported as unsupported by validation and fails here. Per the spec, any
 * evaluation error makes the criterion fail; the error is returned for logs.
 */

import { evaluateSimpleCondition } from './condition';
import type { ArazzoCriterion } from './document';
import {
  type ArazzoRuntimeContext,
  evaluateRuntimeExpression,
  expressionTypeName,
  interpolateExpressions,
  queryJsonPath,
} from './expression';

export const MAX_REGEX_PATTERN_LENGTH = 512;
export const MAX_REGEX_INPUT_LENGTH = 64 * 1024;

/** RFC 9535 function extensions jsonpath-plus does not implement. */
const JSONPATH_FUNCTION_PATTERN = /\b(count|length|match|search|value)\s*\(/;
const QUANTIFIER_AT = /^(?:[*+]|\{\d+(?:,\d*)?\})/;

/**
 * True when a group that repeats (`*`, `+`, `{n}`, `{n,m}`) contains a
 * quantifier or an alternation, at any depth: `(a+)+`, `((a+))+`, `(a|aa)+`,
 * `(.*a){20}`. Those are the catastrophic-backtracking shapes; a regex runs
 * synchronously, so no timeout could interrupt one. Backreferences are refused
 * for the same reason.
 */
function hasRepeatedAmbiguousGroup(pattern: string): boolean {
  const stack: { ambiguous: boolean }[] = [{ ambiguous: false }];
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i] as string;
    const top = stack[stack.length - 1] as { ambiguous: boolean };
    if (char === '\\') {
      if (/[1-9k]/.test(pattern[i + 1] ?? '')) return true;
      i += 1;
    } else if (char === '[') {
      for (i += 1; i < pattern.length && pattern[i] !== ']'; i += 1) {
        if (pattern[i] === '\\') i += 1;
      }
    } else if (char === '(') {
      stack.push({ ambiguous: false });
    } else if (char === ')' && stack.length > 1) {
      const inner = stack.pop() as { ambiguous: boolean };
      const repeated = QUANTIFIER_AT.test(pattern.slice(i + 1));
      if (repeated && inner.ambiguous) return true;
      const parent = stack[stack.length - 1] as { ambiguous: boolean };
      parent.ambiguous ||= inner.ambiguous || repeated;
    } else if (char === '|' || char === '*' || char === '+' || char === '{') {
      top.ambiguous = true;
    }
  }
  return false;
}

export interface CriterionResult {
  passed: boolean;
  error?: string;
}

export function criterionType(criterion: ArazzoCriterion): string {
  return expressionTypeName(criterion.type) ?? 'simple';
}

export function usesJsonPathFunctions(condition: string): boolean {
  return JSONPATH_FUNCTION_PATTERN.test(condition);
}

/** Returns a reason when a regex pattern is unsafe or invalid, otherwise undefined. */
export function regexProblem(pattern: string): string | undefined {
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    return `Regex pattern is longer than ${MAX_REGEX_PATTERN_LENGTH} characters.`;
  }
  if (hasRepeatedAmbiguousGroup(pattern)) {
    return 'Regex pattern repeats a group that contains a quantifier, an alternation or a backreference, which can backtrack catastrophically.';
  }
  try {
    new RegExp(pattern);
  } catch (error) {
    return `Invalid regex: ${error instanceof Error ? error.message : String(error)}`;
  }
  return undefined;
}

function contextText(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function evaluateCriterion(
  criterion: ArazzoCriterion,
  context: ArazzoRuntimeContext
): CriterionResult {
  const type = criterionType(criterion);
  try {
    if (type === 'simple') {
      return { passed: evaluateSimpleCondition(criterion.condition, context) };
    }
    if (typeof criterion.context !== 'string') {
      return { passed: false, error: `A ${type} criterion needs a context expression.` };
    }
    const base = evaluateRuntimeExpression(criterion.context, context);
    const condition = interpolateExpressions(criterion.condition, context);
    if (type === 'regex') {
      const problem = regexProblem(condition);
      if (problem) return { passed: false, error: problem };
      const text = contextText(base);
      if (text === undefined) return { passed: false, error: 'Regex context is null.' };
      if (text.length > MAX_REGEX_INPUT_LENGTH) {
        return { passed: false, error: 'Regex context is too large to match safely.' };
      }
      return { passed: new RegExp(condition).test(text) };
    }
    if (type === 'jsonpath') {
      if (base === null || base === undefined) {
        return { passed: false, error: 'JSONPath context is null.' };
      }
      if (usesJsonPathFunctions(condition)) {
        return {
          passed: false,
          error:
            'JSONPath function extensions (count, length, match, search, value) are not supported.',
        };
      }
      return { passed: queryJsonPath(base, condition).length > 0 };
    }
    return { passed: false, error: `Criterion type '${type}' is not supported.` };
  } catch (error) {
    return { passed: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** All criteria must pass (logical AND); returns the first failure. */
export function evaluateCriteria(
  criteria: readonly ArazzoCriterion[] | undefined,
  context: ArazzoRuntimeContext
): CriterionResult {
  for (const criterion of criteria ?? []) {
    const result = evaluateCriterion(criterion, context);
    if (!result.passed) {
      return {
        passed: false,
        error: result.error
          ? `${criterion.condition}: ${result.error}`
          : `Criterion not met: ${criterion.condition}`,
      };
    }
  }
  return { passed: true };
}
