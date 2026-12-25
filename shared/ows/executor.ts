import { isRecord, writeKey } from '../object-keys';
import {
  collectOwsCalls,
  type OwsBindings,
  type OwsTaskBinding,
  validateOwsArtifactBindings,
} from './bindings';
import {
  createExecutionScope,
  ExecutionStoppedError as OwsStoppedError,
  signalError as scopeSignalError,
  wait,
  withinScope,
} from './execution-scope';
import { evaluateOwsCondition, readOwsPath, resolveOwsValue } from './runtime-expression';
import {
  findOwsPathIssues,
  normalizeOwsWorkflow,
  type OwsWorkflow,
  validateOwsProfile,
} from './workflow-profile';

export const MAX_OWS_ITERATIONS = 1_000;
export const MAX_OWS_EXECUTED_TASKS = 10_000;

export type OwsExecutionStatus = 'success' | 'failed' | 'skipped' | 'stopped';

export interface OwsExecutionStep {
  taskPath: string;
  name: string;
  kind: 'call' | 'do' | 'for' | 'try' | 'wait' | 'set';
  status: OwsExecutionStatus;
  startedAt: number;
  completedAt: number;
  iteration?: number;
  error?: string;
}

export interface OwsExecutionResult {
  status: OwsExecutionStatus;
  steps: OwsExecutionStep[];
  variables: Record<string, unknown>;
  output?: unknown;
  /** Why the run failed or stopped. */
  error?: string;
}

/**
 * Deliberately transport-free boundary for a future platform dispatcher.
 * It receives only an approved resource reference and execution cancellation;
 * OWS endpoint, headers, credentials, and adapter configuration never cross it.
 */
export interface OwsBoundCallRequest {
  taskPath: string;
  binding: OwsTaskBinding;
  call: 'http';
  method: string;
  /** Immutable workflow-scope snapshot at dispatch time. */
  variables: Record<string, unknown>;
  /** Write into the workflow scope (a script's variable writes); undefined removes the name. */
  assign: (updates: Record<string, unknown>) => void;
  /** Record the step as skipped (`pm.execution.skipRequest()`): it leaves no output. */
  skip: () => void;
  signal: AbortSignal;
  timeoutMs?: number;
}

export interface OwsCallDispatcher {
  /**
   * Throws when a call could never be sent (its saved request was renamed or
   * deleted). Asked about every call before the first task runs, so a workflow
   * never stops halfway through for that.
   */
  check?(call: Pick<OwsBoundCallRequest, 'binding' | 'method'>): void;
  dispatch(request: OwsBoundCallRequest): Promise<unknown>;
}

export interface OwsExecutorOptions {
  workflow: OwsWorkflow;
  bindings: OwsBindings;
  variables: Record<string, unknown>;
  dispatcher: OwsCallDispatcher;
  /** Optional caller-owned cap applied to the entire workflow and every call. */
  timeoutMs?: number;
  signal?: AbortSignal;
  onStep?: (step: OwsExecutionStep) => void;
  /** A task starts; `onStep` follows with its outcome. */
  onStepStart?: (step: Pick<OwsExecutionStep, 'taskPath' | 'iteration'>) => void;
}

function taskKind(task: Record<string, unknown>): OwsExecutionStep['kind'] {
  if ('call' in task) return 'call';
  if ('for' in task) return 'for';
  if ('try' in task) return 'try';
  if ('do' in task) return 'do';
  if ('wait' in task) return 'wait';
  return 'set';
}

function durationMs(value: unknown): number {
  if (!isRecord(value)) return 0;
  return (
    (typeof value.days === 'number' ? value.days * 86_400_000 : 0) +
    (typeof value.hours === 'number' ? value.hours * 3_600_000 : 0) +
    (typeof value.minutes === 'number' ? value.minutes * 60_000 : 0) +
    (typeof value.seconds === 'number' ? value.seconds * 1000 : 0) +
    (typeof value.milliseconds === 'number' ? value.milliseconds : 0)
  );
}

function timeoutMs(value: unknown): number | undefined {
  return isRecord(value) && 'after' in value ? durationMs(value.after) : undefined;
}

const UNKNOWN_ERROR = 'Unknown OWS execution error.';
const OWS_STOPPED = 'OWS workflow stopped.';
const signalError = (signal: AbortSignal) => scopeSignalError(signal, OWS_STOPPED);

/** Executes only the profile controls the local executor can enforce. */
export async function executeOwsWorkflow(options: OwsExecutorOptions): Promise<OwsExecutionResult> {
  const workflow = normalizeOwsWorkflow(options.workflow);
  const profile = validateOwsProfile(workflow);
  if (!profile.ok) {
    throw new Error(
      `OWS workflow is outside Restura's executable profile: ${profile.issues[0]?.message}`
    );
  }
  const [pathIssue] = findOwsPathIssues(workflow);
  if (pathIssue) throw new Error(`${pathIssue.path}: ${pathIssue.message}`);
  const bindingValidation = validateOwsArtifactBindings(workflow, options.bindings);
  if (!bindingValidation.ok) {
    throw new Error(bindingValidation.issues[0]?.message ?? 'Invalid OWS bindings artifact.');
  }
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  ) {
    throw new Error('OWS execution timeout cap must be a positive finite number.');
  }
  const variables = { ...options.variables };
  const steps: OwsExecutionStep[] = [];
  for (const { taskPath, name, method } of collectOwsCalls(workflow)) {
    const binding = options.bindings.tasks[taskPath];
    if (!binding) continue;
    try {
      options.dispatcher.check?.({ binding, method });
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : UNKNOWN_ERROR;
      const now = Date.now();
      const step: OwsExecutionStep = {
        ...{ taskPath, name, kind: 'call', status: 'failed', error },
        ...{ startedAt: now, completedAt: now },
      };
      options.onStep?.(step);
      return { status: 'failed', steps: [step], variables, error };
    }
  }
  const documentTimeout = timeoutMs(workflow.timeout);
  const workflowTimeout =
    options.timeoutMs === undefined
      ? documentTimeout
      : documentTimeout === undefined
        ? options.timeoutMs
        : Math.min(documentTimeout, options.timeoutMs);
  const workflowScope = createExecutionScope(
    options.signal,
    workflowTimeout,
    'OWS workflow timed out.',
    OWS_STOPPED
  );

  let executedTasks = 0;
  const executeList = async (
    list: unknown,
    path: string,
    parentSignal: AbortSignal,
    iteration?: number
  ): Promise<void> => {
    if (!Array.isArray(list)) throw new Error(`Invalid OWS task list at ${path}.`);
    for (const [index, entry] of list.entries()) {
      if (parentSignal.aborted) throw signalError(parentSignal);
      if (!isRecord(entry) || Object.keys(entry).length !== 1) {
        throw new Error(`Invalid OWS task at ${path}/${index}.`);
      }
      const first = Object.entries(entry)[0];
      if (!first) throw new Error(`Invalid OWS task at ${path}/${index}.`);
      const [name, taskValue] = first;
      if (!isRecord(taskValue)) throw new Error(`Invalid OWS task at ${path}/${index}/${name}.`);
      const taskPath = `${path}/${index}/${name}`;
      executedTasks += 1;
      if (executedTasks > MAX_OWS_EXECUTED_TASKS) {
        throw new Error(
          `OWS workflow exceeded the ${MAX_OWS_EXECUTED_TASKS} task execution limit.`
        );
      }
      const startedAt = Date.now();
      const step: OwsExecutionStep = {
        taskPath,
        name,
        kind: taskKind(taskValue),
        status: 'success',
        startedAt,
        completedAt: startedAt,
        ...(iteration === undefined ? {} : { iteration }),
      };
      try {
        if (taskValue.if !== undefined && !evaluateOwsCondition(String(taskValue.if), variables)) {
          step.status = 'skipped';
          step.completedAt = Date.now();
          steps.push(step);
          options.onStep?.(step);
          continue;
        }
        options.onStepStart?.(step);
        await withinScope(
          parentSignal,
          timeoutMs(taskValue.timeout),
          'OWS task timed out.',
          async (signal) => {
            if ('set' in taskValue) {
              const set = resolveOwsValue(taskValue.set, variables);
              if (!isRecord(set))
                throw new Error(`OWS set task ${taskPath} must assign an object.`);
              Object.assign(variables, set);
            } else if ('wait' in taskValue) {
              await wait(durationMs(taskValue.wait), signal, OWS_STOPPED);
            } else if ('call' in taskValue) {
              const binding = options.bindings.tasks[taskPath];
              if (!binding) throw new Error(`OWS call ${taskPath} is missing an approved binding.`);
              const withArgs = taskValue.with;
              if (!isRecord(withArgs) || typeof withArgs.method !== 'string') {
                throw new Error(`OWS call ${taskPath} has an invalid binding-only HTTP form.`);
              }
              const taskTimeout = timeoutMs(taskValue.timeout);
              const callTimeout =
                options.timeoutMs === undefined
                  ? taskTimeout
                  : taskTimeout === undefined
                    ? options.timeoutMs
                    : Math.min(taskTimeout, options.timeoutMs);
              const output = await options.dispatcher.dispatch({
                taskPath,
                binding,
                call: 'http',
                method: withArgs.method,
                variables: { ...variables },
                assign: (updates) => {
                  for (const [key, value] of Object.entries(updates)) {
                    if (value === undefined) delete variables[key];
                    else writeKey(variables, key, value);
                  }
                },
                skip: () => {
                  step.status = 'skipped';
                },
                signal,
                ...(callTimeout === undefined ? {} : { timeoutMs: callTimeout }),
              });
              if (step.status === 'skipped') delete variables[name];
              else variables[name] = output;
            } else if ('for' in taskValue) {
              const config = taskValue.for;
              if (
                !isRecord(config) ||
                typeof config.in !== 'string' ||
                typeof config.each !== 'string'
              ) {
                throw new Error(`OWS for task ${taskPath} has an invalid iterator configuration.`);
              }
              const items = readOwsPath(variables, config.in);
              if (!Array.isArray(items)) {
                throw new Error(`OWS for task ${taskPath} requires an array value.`);
              }
              if (items.length > MAX_OWS_ITERATIONS) {
                throw new Error(
                  `OWS for task ${taskPath} exceeds the ${MAX_OWS_ITERATIONS} iteration limit.`
                );
              }
              const indexName = typeof config.at === 'string' ? config.at : undefined;
              const previousItem = variables[config.each];
              const hadPreviousItem = Object.hasOwn(variables, config.each);
              const previousIndex = indexName ? variables[indexName] : undefined;
              const hadPreviousIndex = indexName ? Object.hasOwn(variables, indexName) : false;
              try {
                for (const [itemIndex, item] of items.entries()) {
                  variables[config.each] = item;
                  if (indexName) variables[indexName] = itemIndex;
                  await executeList(taskValue.do, `${taskPath}/do`, signal, itemIndex);
                }
              } finally {
                if (hadPreviousItem) variables[config.each] = previousItem;
                else delete variables[config.each];
                if (indexName) {
                  if (hadPreviousIndex) variables[indexName] = previousIndex;
                  else delete variables[indexName];
                }
              }
            } else if ('try' in taskValue) {
              try {
                await executeList(taskValue.try, `${taskPath}/try`, signal, iteration);
              } catch (error) {
                // Stop and the time limit of this block or one around it end the
                // block. A step inside it that ran out of its own time just failed.
                if (error instanceof OwsStoppedError || signal.aborted) throw error;
                const catchConfig = taskValue.catch;
                if (!isRecord(catchConfig)) throw error;
                const errorName = typeof catchConfig.as === 'string' ? catchConfig.as : 'error';
                variables[errorName] = {
                  message: error instanceof Error ? error.message : 'Unknown workflow error.',
                };
                if ('do' in catchConfig) {
                  await executeList(catchConfig.do, `${taskPath}/catch/do`, signal, iteration);
                }
              }
            } else if ('do' in taskValue) {
              await executeList(taskValue.do, `${taskPath}/do`, signal, iteration);
            } else {
              throw new Error(`OWS task ${taskPath} is not implemented by the safe executor.`);
            }
          },
          OWS_STOPPED
        );
      } catch (error) {
        step.status = error instanceof OwsStoppedError ? 'stopped' : 'failed';
        step.error = error instanceof Error ? error.message : UNKNOWN_ERROR;
        step.completedAt = Date.now();
        steps.push(step);
        options.onStep?.(step);
        throw error;
      }
      step.completedAt = Date.now();
      steps.push(step);
      options.onStep?.(step);
    }
  };

  try {
    await executeList(workflow.do, '/do', workflowScope.signal);
    const output =
      isRecord(workflow) && isRecord(workflow.output) && 'as' in workflow.output
        ? resolveOwsValue(workflow.output.as, variables)
        : undefined;
    return { status: 'success', steps, variables, ...(output === undefined ? {} : { output }) };
  } catch (error) {
    return {
      status: error instanceof OwsStoppedError ? 'stopped' : 'failed',
      steps,
      variables,
      error: error instanceof Error ? error.message : UNKNOWN_ERROR,
    };
  } finally {
    workflowScope.dispose();
  }
}
