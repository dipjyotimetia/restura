/**
 * Arazzo workflow interpreter. Steps go through a backend-supplied dispatcher,
 * so the SSRF guard, header policy and broker guards of that backend apply;
 * this module only decides what to send, in which order, and whether it
 * succeeded. Limits and abort/timeout scopes are shared with the OWS executor.
 */

import {
  createExecutionScope,
  ExecutionStoppedError,
  ExecutionTimeoutError,
  signalError,
  wait,
  withinScope,
} from '../ows/execution-scope';
import { MAX_OWS_EXECUTED_TASKS, type OwsExecutionStatus } from '../ows/executor';
import { checkJsonSchema, schemaErrorsText } from '../protocol/json-schema-check';
import { evaluateCriteria } from './criterion';
import type { ArazzoAction, ArazzoDocument, ArazzoStep, ArazzoWorkflow } from './document';
import { type ArazzoRuntimeContext, resolveArazzoValue } from './expression';
import {
  buildHttpRequest,
  parseResponseBody,
  resolvePayload,
  retryAfterSeconds,
} from './http-request';
import { type ArazzoMessage, type ArazzoSubscription, readCorrelation } from './messages';
import { effectiveActions, effectiveParameters, resolveInputsSchema } from './references';
import {
  type ArazzoMessageTarget,
  type ArazzoResolvedTarget,
  type ArazzoSources,
  applyServerOverride,
  resolveStepTarget,
} from './sources';
import { blockingIssues, validateArazzoDocument } from './validate';

export const MAX_ARAZZO_WORKFLOW_DEPTH = 8;
export const DEFAULT_RECEIVE_TIMEOUT_MS = 30_000;
const MAX_RETRY_WAIT_MS = 300_000;
const STOPPED = 'Arazzo workflow stopped.';

export interface ArazzoHttpCall {
  workflowId: string;
  stepId: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
  timeoutMs?: number;
}

export interface ArazzoHttpResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export interface ArazzoDispatcher {
  http(call: ArazzoHttpCall): Promise<ArazzoHttpResult>;
  send(target: ArazzoMessageTarget, message: ArazzoMessage, signal: AbortSignal): Promise<void>;
  subscribe(target: ArazzoMessageTarget, signal: AbortSignal): Promise<ArazzoSubscription>;
}

export type ArazzoStepKind = 'http' | 'send' | 'receive' | 'workflow';

export interface ArazzoExecutionStep {
  workflowId: string;
  stepId: string;
  kind: ArazzoStepKind;
  status: OwsExecutionStatus;
  startedAt: number;
  completedAt: number;
  attempt: number;
  /** Sub-workflow nesting depth (0 = the workflow that was run). */
  depth: number;
  error?: string;
  request?: { method: string; url: string; headers: Record<string, string>; body?: string };
  response?: ArazzoHttpResult;
  message?: {
    protocol: string;
    address: string;
    headers: Record<string, string>;
    payload: unknown;
  };
  outputs?: Record<string, unknown>;
}

export interface ArazzoExecutionResult {
  status: OwsExecutionStatus;
  workflowId: string;
  steps: ArazzoExecutionStep[];
  outputs: Record<string, unknown>;
  error?: string;
}

export interface ArazzoExecutorOptions {
  document: ArazzoDocument;
  sources: ArazzoSources;
  workflowId: string;
  inputs: Record<string, unknown>;
  /** `<source>` or `<source>.<server>` → base URL / broker URL. */
  serverOverrides?: Record<string, string>;
  dispatcher: ArazzoDispatcher;
  timeoutMs?: number;
  signal?: AbortSignal;
  onStep?: (step: ArazzoExecutionStep) => void;
}

interface WorkflowRun {
  status: 'success' | 'failed';
  outputs: Record<string, unknown>;
  lastStatusCode?: number;
  error?: string;
}

interface StepOutcome {
  context: ArazzoRuntimeContext;
  error?: string;
}

class StepFailure extends Error {}

function stepKind(step: ArazzoStep, target: ArazzoResolvedTarget | undefined): ArazzoStepKind {
  if (typeof step.workflowId === 'string') return 'workflow';
  if (target?.kind === 'message') return target.action;
  return 'http';
}

function evaluateOutputs(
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

export async function executeArazzoWorkflow(
  options: ArazzoExecutorOptions
): Promise<ArazzoExecutionResult> {
  const { document } = options;
  const steps: ArazzoExecutionStep[] = [];
  const fail = (error: string): ArazzoExecutionResult => ({
    status: 'failed',
    workflowId: options.workflowId,
    steps,
    outputs: {},
    error,
  });
  if (!document.workflows?.some((workflow) => workflow.workflowId === options.workflowId)) {
    return fail(`Workflow '${options.workflowId}' does not exist.`);
  }
  const blocking = blockingIssues(
    document,
    validateArazzoDocument(document, options.sources),
    options.workflowId
  );
  if (blocking.length > 0) {
    return fail(
      `Workflow '${options.workflowId}' cannot run: ${blocking.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`
    );
  }
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  ) {
    return fail('Arazzo execution timeout cap must be a positive finite number.');
  }

  const sourceDescriptions: ArazzoRuntimeContext['sourceDescriptions'] = {};
  for (const source of document.sourceDescriptions) {
    sourceDescriptions[source.name] = {
      name: source.name,
      url: source.url,
      ...(source.type ? { type: source.type } : {}),
    };
  }
  const workflowsState: ArazzoRuntimeContext['workflows'] = {};
  const completedWorkflows = new Map<string, WorkflowRun>();
  let executed = 0;

  const resolveTarget = (step: ArazzoStep): ArazzoResolvedTarget => {
    const resolved = resolveStepTarget(step, document, options.sources);
    if (!resolved.ok) throw new StepFailure(resolved.message);
    return applyServerOverride(resolved.target, options.serverOverrides);
  };

  const runWorkflow = async (
    workflowId: string,
    inputs: Record<string, unknown>,
    depth: number,
    signal: AbortSignal
  ): Promise<WorkflowRun> => {
    if (depth >= MAX_ARAZZO_WORKFLOW_DEPTH) {
      throw new Error(`Workflows nest deeper than ${MAX_ARAZZO_WORKFLOW_DEPTH} levels.`);
    }
    const workflow = document.workflows.find(
      (candidate) => candidate.workflowId === workflowId
    ) as ArazzoWorkflow;
    for (const dependency of workflow.dependsOn ?? []) {
      if (completedWorkflows.has(dependency)) continue;
      const run = await runWorkflow(dependency, {}, depth + 1, signal);
      if (run.status !== 'success') {
        return {
          status: 'failed',
          outputs: {},
          error: `Dependency '${dependency}' failed: ${run.error ?? 'unknown error'}`,
        };
      }
    }
    if (workflow.inputs !== undefined) {
      const { schema } = resolveInputsSchema(document, workflow.inputs);
      const check = checkJsonSchema(schema, inputs);
      if (!check.valid) {
        return {
          status: 'failed',
          outputs: {},
          error: `Inputs do not match the workflow's schema: ${schemaErrorsText(check.errors)}`,
        };
      }
    }
    workflowsState[workflowId] = { inputs, outputs: {} };
    const stepOutputs: ArazzoRuntimeContext['steps'] = {};
    const completedSteps = new Set<string>();
    const baseContext = (): ArazzoRuntimeContext => ({
      inputs,
      outputs: {},
      steps: stepOutputs,
      workflows: workflowsState,
      sourceDescriptions,
      ...(document.components
        ? { components: document.components as Record<string, unknown> }
        : {}),
      ...(document.$self ? { self: document.$self } : {}),
    });

    // Arm every receive step's subscription before the first step runs.
    const subscriptions = new Map<string, ArazzoSubscription>();
    const finish = async (run: WorkflowRun): Promise<WorkflowRun> => {
      run.outputs = evaluateOutputs(workflow.outputs, baseContext());
      workflowsState[workflowId] = { inputs, outputs: run.outputs };
      return run;
    };
    try {
      for (const step of workflow.steps) {
        if (typeof step.workflowId === 'string') continue;
        let target: ArazzoResolvedTarget;
        try {
          target = resolveTarget(step);
        } catch {
          continue; // reported when the step runs
        }
        if (target.kind === 'message' && target.action === 'receive') {
          subscriptions.set(step.stepId, await options.dispatcher.subscribe(target, signal));
        }
      }

      let lastStatusCode: number | undefined;
      let index = 0;
      while (index < workflow.steps.length) {
        if (signal.aborted) throw signalError(signal, STOPPED);
        const step = workflow.steps[index] as ArazzoStep;
        const retries = new Map<string, number>();
        let attempt = 0;
        let next: number | 'end-success' | 'end-failed' | undefined;
        let failureMessage: string | undefined;
        for (;;) {
          attempt += 1;
          executed += 1;
          if (executed > MAX_OWS_EXECUTED_TASKS) {
            throw new Error(
              `Arazzo workflow exceeded the ${MAX_OWS_EXECUTED_TASKS} step execution limit.`
            );
          }
          const record: ArazzoExecutionStep = {
            workflowId,
            stepId: step.stepId,
            kind: 'http',
            status: 'success',
            startedAt: Date.now(),
            completedAt: Date.now(),
            attempt,
            depth,
          };
          let outcome: StepOutcome;
          try {
            outcome = await runStep(
              step,
              workflow,
              record,
              baseContext(),
              depth,
              signal,
              subscriptions,
              completedSteps
            );
          } catch (error) {
            if (
              error instanceof ExecutionStoppedError ||
              (error instanceof ExecutionTimeoutError && signal.aborted)
            ) {
              record.status = error instanceof ExecutionStoppedError ? 'stopped' : 'failed';
              record.error = error.message;
              record.completedAt = Date.now();
              steps.push(record);
              options.onStep?.(record);
              throw error;
            }
            outcome = {
              context: baseContext(),
              error: error instanceof Error ? error.message : String(error),
            };
          }
          if (outcome.context.statusCode !== undefined) lastStatusCode = outcome.context.statusCode;
          const criteria = outcome.error
            ? { passed: false, error: outcome.error }
            : evaluateCriteria(step.successCriteria, outcome.context);
          if (criteria.passed) {
            const outputs = evaluateOutputs(step.outputs, outcome.context);
            stepOutputs[step.stepId] = { outputs };
            completedSteps.add(step.stepId);
            record.outputs = outputs;
            record.completedAt = Date.now();
            steps.push(record);
            options.onStep?.(record);
            const action = firstMatching(
              effectiveActions(document, workflow.successActions, step.onSuccess, 'successActions'),
              outcome.context
            );
            next = actionTarget(action, workflow, index, 'end-success');
            break;
          }
          record.status = 'failed';
          record.error = criteria.error;
          record.completedAt = Date.now();
          steps.push(record);
          options.onStep?.(record);
          failureMessage = `Step '${step.stepId}' failed: ${criteria.error ?? 'success criteria not met'}`;
          const actions = effectiveActions(
            document,
            workflow.failureActions,
            step.onFailure,
            'failureActions'
          );
          let chosen: ArazzoAction | undefined;
          for (const action of actions) {
            if (!evaluateCriteria(action.criteria, outcome.context).passed) continue;
            if (action.type === 'retry') {
              const used = retries.get(action.name) ?? 0;
              if (used >= (action.retryLimit ?? 1)) continue;
              retries.set(action.name, used + 1);
            }
            chosen = action;
            break;
          }
          if (chosen?.type === 'retry') {
            const seconds =
              retryAfterSeconds(outcome.context.response?.headers) ?? chosen.retryAfter ?? 0;
            await wait(Math.min(seconds * 1000, MAX_RETRY_WAIT_MS), signal, STOPPED);
            continue;
          }
          next = chosen ? actionTarget(chosen, workflow, index, 'end-failed') : 'end-failed';
          break;
        }
        if (next === 'end-success')
          return await finish({
            status: 'success',
            outputs: {},
            ...(lastStatusCode === undefined ? {} : { lastStatusCode }),
          });
        if (next === 'end-failed') {
          return await finish({
            status: 'failed',
            outputs: {},
            error: failureMessage ?? 'Workflow ended by a failure action.',
            ...(lastStatusCode === undefined ? {} : { lastStatusCode }),
          });
        }
        index = next ?? index + 1;
      }
      return await finish({
        status: 'success',
        outputs: {},
        ...(lastStatusCode === undefined ? {} : { lastStatusCode }),
      });
    } finally {
      await Promise.allSettled(
        [...subscriptions.values()].map((subscription) => subscription.close())
      );
    }
  };

  const runStep = async (
    step: ArazzoStep,
    workflow: ArazzoWorkflow,
    record: ArazzoExecutionStep,
    context: ArazzoRuntimeContext,
    depth: number,
    signal: AbortSignal,
    subscriptions: Map<string, ArazzoSubscription>,
    completedSteps: Set<string>
  ): Promise<StepOutcome> => {
    for (const dependency of step.dependsOn ?? []) {
      if (!completedSteps.has(dependency)) {
        throw new StepFailure(`Step '${dependency}' must complete before '${step.stepId}'.`);
      }
    }
    const parameters = effectiveParameters(document, workflow, step.parameters);
    if (typeof step.workflowId === 'string') {
      record.kind = 'workflow';
      const inputs: Record<string, unknown> = {};
      for (const parameter of parameters)
        inputs[parameter.name] = resolveArazzoValue(parameter.value, context);
      const run = await runWorkflow(step.workflowId, inputs, depth + 1, signal);
      const subContext: ArazzoRuntimeContext = {
        ...context,
        outputs: run.outputs,
        ...(run.lastStatusCode === undefined ? {} : { statusCode: run.lastStatusCode }),
      };
      return run.status === 'success'
        ? { context: subContext }
        : { context: subContext, error: run.error ?? `Workflow '${step.workflowId}' failed.` };
    }

    const target = resolveTarget(step);
    record.kind = stepKind(step, target);
    if (target.kind === 'http') {
      const built = buildHttpRequest(target, parameters, step.requestBody, context);
      record.request = {
        method: built.method,
        url: built.url,
        headers: built.headers,
        ...(built.body === undefined ? {} : { body: built.body }),
      };
      const timeoutMs = step.timeout ?? options.timeoutMs;
      const response = await withinScope(
        signal,
        step.timeout,
        `Step '${step.stepId}' timed out after ${step.timeout} ms.`,
        (stepSignal) =>
          options.dispatcher.http({
            workflowId: workflow.workflowId,
            stepId: step.stepId,
            method: built.method,
            url: built.url,
            headers: built.headers,
            ...(built.body === undefined ? {} : { body: built.body }),
            signal: stepSignal,
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
          }),
        STOPPED
      );
      record.response = response;
      return {
        context: {
          ...context,
          url: built.url,
          method: built.method,
          statusCode: response.statusCode,
          request: built.exchange,
          response: {
            headers: response.headers,
            body: parseResponseBody(response.body, response.headers),
          },
        },
      };
    }

    if (target.action === 'send') {
      const headers: Record<string, string> = {};
      for (const parameter of parameters) {
        if (parameter.in !== 'header' && parameter.in !== undefined) continue;
        const value = resolveArazzoValue(parameter.value, context);
        if (value !== undefined)
          headers[parameter.name] = typeof value === 'string' ? value : JSON.stringify(value);
      }
      const payload = step.requestBody
        ? resolvePayload(
            step.requestBody,
            context,
            step.requestBody.contentType ?? 'application/json'
          )
        : null;
      const address = resolveAddress(target.address, parameters, context);
      record.message = { protocol: target.protocol, address, headers, payload };
      await withinScope(
        signal,
        step.timeout,
        `Step '${step.stepId}' timed out after ${step.timeout} ms.`,
        (stepSignal) =>
          options.dispatcher.send({ ...target, address }, { headers, payload }, stepSignal),
        STOPPED
      );
      return { context: { ...context, message: { headers, payload } } };
    }

    const subscription = subscriptions.get(step.stepId);
    if (!subscription)
      throw new StepFailure(`No subscription is open for receive step '${step.stepId}'.`);
    const correlation =
      step.correlationId === undefined
        ? undefined
        : resolveArazzoValue(step.correlationId, context);
    const location = target.correlationLocation;
    const timeout = Math.max(1, step.timeout ?? DEFAULT_RECEIVE_TIMEOUT_MS);
    const matches = (message: ArazzoMessage): boolean => {
      if (correlation !== undefined && location) {
        const value = readCorrelation(message, location);
        return value !== undefined && String(value) === String(correlation);
      }
      return evaluateCriteria(step.successCriteria, { ...context, message }).passed;
    };
    const message = await subscription.next(matches, timeout, signal);
    record.message = {
      protocol: target.protocol,
      address: target.address,
      headers: message.headers,
      payload: message.payload,
    };
    return { context: { ...context, message } };
  };

  const scope = createExecutionScope(
    options.signal,
    options.timeoutMs,
    'Arazzo workflow timed out.',
    STOPPED
  );
  try {
    const run = await runWorkflow(options.workflowId, options.inputs, 0, scope.signal);
    return {
      status: run.status,
      workflowId: options.workflowId,
      steps,
      outputs: run.outputs,
      ...(run.error ? { error: run.error } : {}),
    };
  } catch (error) {
    return {
      status: error instanceof ExecutionStoppedError ? 'stopped' : 'failed',
      workflowId: options.workflowId,
      steps,
      outputs: {},
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    scope.dispose();
  }
}

function firstMatching(
  actions: ArazzoAction[],
  context: ArazzoRuntimeContext
): ArazzoAction | undefined {
  return actions.find((action) => evaluateCriteria(action.criteria, context).passed);
}

function actionTarget(
  action: ArazzoAction | undefined,
  workflow: ArazzoWorkflow,
  index: number,
  endState: 'end-success' | 'end-failed'
): number | 'end-success' | 'end-failed' | undefined {
  if (!action) return endState === 'end-success' ? index + 1 : 'end-failed';
  if (action.type === 'end') return endState;
  if (action.type === 'goto' && typeof action.stepId === 'string') {
    const target = workflow.steps.findIndex((step) => step.stepId === action.stepId);
    if (target !== -1) return target;
  }
  throw new Error(`Action '${action.name}' cannot be executed.`);
}

/** Substitutes `{name}` channel parameters from `in: path` step parameters (AsyncAPI 3). */
function resolveAddress(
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
