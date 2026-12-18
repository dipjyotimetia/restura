// "Save as regression case": copy a failed eval cell's inputs into a dataset of
// regression cases, so a failure found once is re-checked on every later run.
import { type ContentBlock, serializeContentBlocks } from '@shared/agent-lab';
import { redactBody } from '@shared/protocol/ai/redaction';
import type { Dataset, DatasetCase, EvalCellResult } from '../types';

export const REGRESSION_DATASET_NAME = 'Regression cases';

/** Short reason the cell failed, kept on the case as its reference note. */
export function failureNote(cell: EvalCellResult, modelLabel: string): string {
  const failedScores = cell.scores
    .filter((score) => !score.passed)
    .map((score) => `${score.kind}${score.detail ? `: ${score.detail}` : ''}`);
  const reason = cell.error ?? (failedScores.join('; ') || 'failed');
  return `Failed on ${modelLabel}: ${reason}`.slice(0, 2_000);
}

/**
 * The regression dataset with `source` appended, or undefined when an equal
 * case (same vars, turns and expected output) is already in it.
 */
export function withRegressionCase(
  existing: Dataset | undefined,
  source: DatasetCase,
  /** Why it failed, kept as the reference when there is no gold answer. */
  note?: string
): (Pick<Dataset, 'name' | 'cases'> & { id?: string }) | undefined {
  const cases = existing?.cases ?? [];
  const key = (c: DatasetCase) => JSON.stringify([c.vars, c.turns ?? null, c.expected ?? null]);
  if (cases.some((c) => key(c) === key(source))) return undefined;
  const ids = new Set(cases.map((c) => c.id));
  let id = `${source.id}-regression`;
  for (let n = 2; ids.has(id); n++) id = `${source.id}-regression-${n}`;
  const added: DatasetCase = {
    id,
    vars: { ...source.vars },
    ...(source.expected !== undefined ? { expected: source.expected } : {}),
    // Keep the gold answer when there is one; otherwise record why it failed.
    ...(source.reference || note ? { reference: source.reference || note } : {}),
    ...(source.turns ? { turns: source.turns.map((turn) => ({ ...turn })) } : {}),
    ...(source.split ? { split: source.split } : {}),
  };
  return {
    ...(existing ? { id: existing.id } : {}),
    name: existing?.name ?? REGRESSION_DATASET_NAME,
    cases: [...cases, added],
  };
}

/** The parts of an agent-suite trial a regression case is built from. */
export interface AgentTrialForRegression {
  taskId: string;
  agentId: string;
  status: string;
  error?: string;
  scores: Array<{ graderId: string; passed: boolean; detail?: string }>;
}

/**
 * A dataset case from a failed agent trial: the task input becomes `{{input}}`
 * and the task's reference (or why the trial failed) the reference, so a
 * prompt eval re-checks the same question. Text that came back from a model or
 * tool is redacted before it is stored.
 */
export function agentTrialRegressionCase(
  trial: AgentTrialForRegression,
  task: { input: ContentBlock[]; reference?: ContentBlock[] }
): DatasetCase {
  const failedGraders = trial.scores
    .filter((score) => !score.passed)
    .map((score) => `${score.graderId}${score.detail ? `: ${score.detail}` : ''}`);
  const reason = trial.error ?? (failedGraders.join('; ') || trial.status);
  const note = redactBody(`Failed on agent ${trial.agentId}: ${reason}`, 'default').slice(0, 2_000);
  const reference = task.reference ? serializeContentBlocks(task.reference) : undefined;
  return {
    id: `agent-${trial.taskId}`,
    vars: { input: serializeContentBlocks(task.input) },
    // An empty task reference is no gold answer.
    reference: reference || note,
  };
}
