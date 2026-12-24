/** Reading an execution's flat step list: what failed, and one row per task. */
import type { OwsExecutionResult, OwsExecutionStatus, OwsExecutionStep } from './executor';

const isInside = (step: OwsExecutionStep, parent: OwsExecutionStep) =>
  step.taskPath.startsWith(`${parent.taskPath}/`);
const didNotFinish = (step: OwsExecutionStep) =>
  step.status === 'failed' || step.status === 'stopped';

/** The innermost step that ended the run (a failure also fails every block around it). */
export function owsFailedStep(
  result: Pick<OwsExecutionResult, 'status' | 'steps'>
): OwsExecutionStep | undefined {
  if (result.status === 'success') return undefined;
  let cause: OwsExecutionStep | undefined;
  for (const step of result.steps.toReversed()) {
    if (!didNotFinish(step) || (cause && !isInside(step, cause))) break;
    cause = step;
  }
  return cause;
}

/** "getUser: the request failed", for a run that did not succeed. */
export function owsFailureSummary(
  result: Pick<OwsExecutionResult, 'status' | 'steps' | 'error'>
): string {
  const step = owsFailedStep(result);
  const reason = step?.error ?? result.error ?? 'Unknown workflow error.';
  if (!step) return reason;
  const iteration = step.iteration === undefined ? '' : ` (iteration ${step.iteration + 1})`;
  return `${step.name}${iteration}: ${reason}`;
}

export interface OwsTaskSummary {
  /** The worst outcome over every run of the task: a loop runs one many times. */
  status: OwsExecutionStatus;
  runs: number;
  /** Runs left out by an `if` or by `pm.execution.skipRequest()`. */
  skips: number;
  /** Runs that did not finish. */
  failures: number;
  /** The first failure's reason, left out where a step inside the block already gives it. */
  error?: string;
}

const SEVERITY: Record<OwsExecutionStatus, number> = {
  skipped: 0,
  success: 1,
  stopped: 2,
  failed: 3,
};

/** One summary per task path. */
export function summarizeOwsSteps(steps: readonly OwsExecutionStep[]): Map<string, OwsTaskSummary> {
  const summaries = new Map<string, OwsTaskSummary>();
  for (const step of steps) {
    const summary = summaries.get(step.taskPath) ?? {
      status: 'skipped' as OwsExecutionStatus,
      runs: 0,
      skips: 0,
      failures: 0,
    };
    summary.runs += 1;
    if (step.status === 'skipped') summary.skips += 1;
    if (SEVERITY[step.status] > SEVERITY[summary.status]) summary.status = step.status;
    if (didNotFinish(step)) {
      summary.failures += 1;
      const passedOn = steps.some(
        (inner) => inner !== step && isInside(inner, step) && inner.error === step.error
      );
      if (summary.error === undefined && step.error && !passedOn) {
        const run = step.iteration === undefined ? '' : `Iteration ${step.iteration + 1}: `;
        summary.error = run + step.error;
      }
    }
    summaries.set(step.taskPath, summary);
  }
  return summaries;
}
