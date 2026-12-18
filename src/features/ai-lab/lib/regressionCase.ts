// "Save as regression case": copy a failed eval cell's inputs into a dataset of
// regression cases, so a failure found once is re-checked on every later run.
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
  note: string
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
    reference: source.reference ?? note,
    ...(source.turns ? { turns: source.turns.map((turn) => ({ ...turn })) } : {}),
    ...(source.split ? { split: source.split } : {}),
  };
  return {
    ...(existing ? { id: existing.id } : {}),
    name: existing?.name ?? REGRESSION_DATASET_NAME,
    cases: [...cases, added],
  };
}
