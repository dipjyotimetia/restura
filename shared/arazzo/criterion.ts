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
/** Nested unbounded quantifiers such as `(a+)+`, the usual catastrophic-backtracking shape. */
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d+,\d*\})/;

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
  if (NESTED_QUANTIFIER.test(pattern)) {
    return 'Regex pattern nests unbounded quantifiers, which can backtrack catastrophically.';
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
