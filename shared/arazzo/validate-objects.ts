/**
 * Object-level checks used by `validate.ts`: parameters, selectors, criteria,
 * actions and outputs. Each reports through the caller's `err`/`warn`.
 */

import { isRecord } from '../object-keys';
import { parseSimpleCondition } from './condition';
import { criterionType, regexProblem, usesJsonPathFunctions } from './criterion';
import type {
  ArazzoAction,
  ArazzoCriterion,
  ArazzoDocument,
  ArazzoParameter,
  ArazzoReusable,
  ArazzoStep,
  ArazzoWorkflow,
} from './document';
import { errorText } from './document';
import { expressionTypeName, isSelectorObject } from './expression';
import { readJsonPath } from './json-path';
import { effectiveParameters, isReusable, resolveAction, resolveParameter } from './references';
import type { ArazzoHttpTarget } from './sources';

export type Report = (code: string, at: string, message: string) => void;

const OUTPUT_KEY = /^[a-zA-Z0-9.\-_]+$/;
const PARAMETER_LOCATIONS = new Set(['path', 'query', 'header', 'cookie']);

export function checkDeclaredParameters(
  document: ArazzoDocument,
  workflow: ArazzoWorkflow,
  step: ArazzoStep,
  target: ArazzoHttpTarget,
  path: string,
  err: (code: string, at: string, message: string) => void,
  warn: (code: string, at: string, message: string) => void
): void {
  const parameters = effectiveParameters(document, workflow, step.parameters);
  const declared = target.declaredParameters;
  const same = (a: { name: string; in?: string }, b: { name: string; in: string }) =>
    a.in === b.in &&
    (a.in === 'header' ? a.name.toLowerCase() === b.name.toLowerCase() : a.name === b.name);
  for (const parameter of parameters) {
    if (parameter.in === undefined || parameter.in === 'querystring') continue;
    if (!declared.some((entry) => same(parameter, entry))) {
      warn(
        'undeclared-parameter',
        `${path}/parameters`,
        `Parameter '${parameter.name}' (in: ${parameter.in}) is not declared by ${target.method} ${target.pathTemplate}.`
      );
    }
  }
  for (const match of target.pathTemplate.matchAll(/\{([^}]+)\}/g)) {
    const name = match[1] ?? '';
    if (!parameters.some((parameter) => parameter.in === 'path' && parameter.name === name)) {
      err(
        'missing-path-parameter',
        `${path}/parameters`,
        `Path parameter '${name}' of ${target.method} ${target.pathTemplate} has no value.`
      );
    }
  }
}

export function validateParameters(
  document: ArazzoDocument,
  entries: Array<ArazzoParameter | ArazzoReusable> | undefined,
  path: string,
  err: Report,
  warn: Report,
  forWorkflow = false
): void {
  if (entries === undefined) return;
  if (!Array.isArray(entries)) {
    err('invalid-parameters', path, 'parameters must be a list.');
    return;
  }
  const seen = new Set<string>();
  entries.forEach((entry, index) => {
    const at = `${path}/${index}`;
    const parameter = resolveParameter(entry, document);
    if (!parameter) {
      err(
        'unresolved-reference',
        at,
        `Reference '${isReusable(entry) ? entry.reference : ''}' does not resolve to a component parameter.`
      );
      return;
    }
    if (typeof parameter.name !== 'string') {
      err('invalid-parameter', at, 'A parameter needs a name.');
      return;
    }
    if (parameter.in === 'querystring') {
      err(
        'unsupported-querystring',
        `${at}/in`,
        "Parameter location 'querystring' is not supported."
      );
    } else if (parameter.in !== undefined && !PARAMETER_LOCATIONS.has(parameter.in)) {
      err(
        'invalid-parameter-location',
        `${at}/in`,
        `Parameter location '${String(parameter.in)}' is not valid.`
      );
    }
    const key = `${forWorkflow ? '' : (parameter.in ?? '')}:${parameter.name}`;
    if (seen.has(key))
      err('duplicate-parameter', at, `Parameter '${parameter.name}' is listed twice.`);
    seen.add(key);
    checkSelectorValues(parameter.value, `${at}/value`, err, warn);
  });
}

export function checkSelectorValues(
  value: unknown,
  path: string,
  err: Report,
  warn: Report,
  depth = 0
): void {
  if (depth > 32) return;
  if (isSelectorObject(value)) {
    const type = expressionTypeName(value.type);
    if (type !== 'jsonpath' && type !== 'jsonpointer') {
      err(
        'unsupported-selector',
        path,
        `Selector type '${type ?? 'unknown'}' is not supported (jsonpath, jsonpointer).`
      );
    } else if (type === 'jsonpath') warnJsonPath(value.selector, `${path}/selector`, warn);
    return;
  }
  if (Array.isArray(value))
    value.forEach((item, i) => checkSelectorValues(item, `${path}/${i}`, err, warn, depth + 1));
  else if (isRecord(value))
    for (const [key, item] of Object.entries(value))
      checkSelectorValues(item, `${path}/${key}`, err, warn, depth + 1);
}

/** Warns of a path that RFC 9535 refuses or reads another way. A path with `{$expr}` is not known yet. */
function warnJsonPath(path: string, at: string, warn: Report): void {
  const problem = path.includes('{$') ? undefined : readJsonPath(path).problem;
  if (problem) warn('nonstandard-jsonpath', at, problem);
}

export function validateCriteria(
  criteria: ArazzoCriterion[] | undefined,
  path: string,
  err: (code: string, at: string, message: string) => void,
  warn: (code: string, at: string, message: string) => void
): void {
  if (criteria === undefined) return;
  if (!Array.isArray(criteria)) {
    err('invalid-criteria', path, 'Criteria must be a list.');
    return;
  }
  criteria.forEach((criterion, index) => {
    const at = `${path}/${index}`;
    if (!isRecord(criterion) || typeof criterion.condition !== 'string') {
      err('invalid-criterion', at, 'A criterion needs a condition string.');
      return;
    }
    const type = criterionType(criterion);
    if (type !== 'simple' && typeof criterion.context !== 'string') {
      err('missing-criterion-context', at, `A ${type} criterion needs a context.`);
    }
    if (type === 'simple') {
      try {
        parseSimpleCondition(criterion.condition);
      } catch (error) {
        err(
          'invalid-condition',
          `${at}/condition`,
          `Condition '${criterion.condition}' does not parse: ${errorText(error)}`
        );
      }
    } else if (type === 'regex') {
      const problem = criterion.condition.includes('{$')
        ? undefined
        : regexProblem(criterion.condition);
      if (problem) err('invalid-regex', `${at}/condition`, problem);
    } else if (type === 'jsonpath') {
      if (usesJsonPathFunctions(criterion.condition)) {
        warn(
          'unsupported-jsonpath-function',
          `${at}/condition`,
          `'${criterion.condition}' uses RFC 9535 function extensions, which are not supported; the criterion always fails.`
        );
      } else {
        warnJsonPath(criterion.condition, `${at}/condition`, warn);
      }
    } else if (type === 'xpath') {
      err('unsupported-xpath', at, 'XPath criteria are not supported.');
    } else {
      err('unsupported-criterion-type', at, `Criterion type '${type}' is not supported.`);
    }
  });
}

export function validateActions(
  document: ArazzoDocument,
  entries: Array<ArazzoAction | ArazzoReusable> | undefined,
  path: string,
  group: 'successActions' | 'failureActions',
  stepIds: Set<string>,
  err: (code: string, at: string, message: string) => void,
  warn: (code: string, at: string, message: string) => void
): void {
  if (entries === undefined) return;
  if (!Array.isArray(entries)) {
    err('invalid-actions', path, 'Actions must be a list.');
    return;
  }
  entries.forEach((entry, index) => {
    const at = `${path}/${index}`;
    const action = resolveAction(entry, document, group);
    if (!action) {
      err(
        'unresolved-reference',
        at,
        `Reference '${isReusable(entry) ? entry.reference : ''}' does not resolve to a component action.`
      );
      return;
    }
    const allowed = group === 'successActions' ? ['end', 'goto'] : ['end', 'goto', 'retry'];
    if (!allowed.includes(action.type)) {
      err(
        'invalid-action-type',
        `${at}/type`,
        `Action type '${String(action.type)}' is not valid here.`
      );
    }
    if (
      action.type === 'goto' &&
      typeof action.stepId !== 'string' &&
      typeof action.workflowId !== 'string'
    ) {
      err('invalid-goto', at, 'A goto action needs a stepId or workflowId.');
    }
    if (typeof action.workflowId === 'string') {
      err(
        'unsupported-action-workflow',
        at,
        `${action.type} to a workflow is not supported; use a stepId.`
      );
    }
    if (action.type === 'retry' && typeof action.stepId === 'string') {
      err('unsupported-retry-target', at, 'retry with a stepId is not supported.');
    }
    if (typeof action.stepId === 'string' && !stepIds.has(action.stepId)) {
      err(
        'unknown-step',
        `${at}/stepId`,
        `Step '${action.stepId}' does not exist in this workflow.`
      );
    }
    if (
      action.retryAfter !== undefined &&
      !(typeof action.retryAfter === 'number' && action.retryAfter >= 0)
    ) {
      err(
        'invalid-retry-after',
        `${at}/retryAfter`,
        'retryAfter must be a non-negative number of seconds.'
      );
    }
    if (
      action.retryLimit !== undefined &&
      !(Number.isInteger(action.retryLimit) && action.retryLimit >= 0)
    ) {
      err('invalid-retry-limit', `${at}/retryLimit`, 'retryLimit must be a non-negative integer.');
    }
    validateCriteria(action.criteria, `${at}/criteria`, err, warn);
  });
}

export function validateOutputs(
  outputs: Record<string, unknown> | undefined,
  path: string,
  err: Report,
  warn: Report
): void {
  if (outputs === undefined) return;
  if (!isRecord(outputs)) {
    err('invalid-outputs', path, 'outputs must be a map.');
    return;
  }
  for (const [key, value] of Object.entries(outputs)) {
    if (!OUTPUT_KEY.test(key))
      err(
        'invalid-output-name',
        `${path}/${key}`,
        `Output name '${key}' must match ^[a-zA-Z0-9.\\-_]+$.`
      );
    checkSelectorValues(value, `${path}/${key}`, err, warn);
  }
}
