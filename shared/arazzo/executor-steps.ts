/** Pure helpers for the Arazzo executor: step kinds, outputs and action targets. */
import { type CriterionResult, evaluateCriteria } from './criterion';
import type { ArazzoAction, ArazzoStep, ArazzoWorkflow } from './document';
import { type ArazzoRuntimeContext, resolveArazzoValue } from './expression';
import type { ArazzoResolvedTarget } from './sources';

export type ArazzoStepKind = 'http' | 'send' | 'receive' | 'workflow';

export function stepKind(
  step: ArazzoStep,
  target: ArazzoResolvedTarget | undefined
): ArazzoStepKind {
  if (typeof step.workflowId === 'string') return 'workflow';
  if (target?.kind === 'message') return target.action;
  return 'http';
}

export function evaluateOutputs(
  outputs: Record<string, unknown> | undefined,
  context: ArazzoRuntimeContext
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, expression] of Object.entries(outputs ?? {})) {
    const value = resolveArazzoValue(expression, context);
    if (value !== undefined) result[name] = value;
  }
  return result;
}

export function firstMatching(
  actions: ArazzoAction[],
  context: ArazzoRuntimeContext
): ArazzoAction | undefined {
  return actions.find((action) => evaluateCriteria(action.criteria, context).passed);
}

/**
 * A step that states no successCriteria. An HTTP step then needs a 2xx, as in OWS
 * workflows and collection runs, unless one of its success actions asks for
 * exactly this response. `actions` holds the effective ones: the step's, the
 * workflow's, and those from `components`.
 */
export function defaultSuccess(
  { kind }: { kind: ArazzoStepKind },
  actions: readonly ArazzoAction[],
  context: ArazzoRuntimeContext
): CriterionResult {
  const status = context.statusCode;
  if (kind !== 'http' || status === undefined || (status >= 200 && status < 300)) {
    return { passed: true };
  }
  const expected = actions.some(
    (action) => action.criteria?.length && evaluateCriteria(action.criteria, context).passed
  );
  return expected
    ? { passed: true }
    : {
        passed: false,
        error: `HTTP ${status}. A step without successCriteria needs a status from 200 to 299.`,
      };
}

export function actionTarget(
  action: ArazzoAction | undefined,
  workflow: ArazzoWorkflow,
  index: number,
  endState: 'end-success' | 'end-failed'
): number | 'end-success' | 'end-failed' {
  if (!action) return endState === 'end-success' ? index + 1 : 'end-failed';
  if (action.type === 'end') return endState;
  if (action.type === 'goto' && typeof action.stepId === 'string') {
    const target = workflow.steps.findIndex((step) => step.stepId === action.stepId);
    if (target !== -1) return target;
  }
  throw new Error(`Action '${action.name}' cannot be executed.`);
}

/** Substitutes `{name}` channel parameters from `in: path` step parameters (AsyncAPI 3). */
export function resolveAddress(
  address: string,
  parameters: ReadonlyArray<{ name: string; in?: string; value: unknown }>,
  context: ArazzoRuntimeContext
): string {
  return address.replace(/\{([^}]+)\}/g, (whole, name: string) => {
    const parameter = parameters.find(
      (candidate) => candidate.name === name && candidate.in === 'path'
    );
    if (!parameter) return whole;
    const value = resolveArazzoValue(parameter.value, context);
    return value === undefined ? whole : String(value);
  });
}
