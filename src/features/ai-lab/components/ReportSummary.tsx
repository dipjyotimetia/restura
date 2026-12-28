import { ArrowDown, ArrowUp } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { HelpTip } from '@/components/ui/spatial';
import { percentile } from '@/lib/shared/latencyStats';
import { cn } from '@/lib/shared/utils';
import { modelKey, parseModelKey } from '../lib/modelOptions';
import type { Dataset, EvalCellResult, EvalRun } from '../types';

export interface ModelStats {
  /** `providerConfigId:model` key. */
  key: string;
  label: string;
  total: number;
  passed: number;
  passRate: number;
  p50: number;
  p95: number;
  /** The model answered through a provider batch: its latencies are not recorded. */
  batched?: boolean;
  cost: number | null;
}

/** Friendly label for a model key: run-captured label > raw model id. */
export function labelForModel(run: EvalRun, key: string): string {
  return run.modelLabels?.[key] ?? (parseModelKey(key).model || key);
}

export function statsByModel(run: EvalRun): ModelStats[] {
  const groups = new Map<string, EvalCellResult[]>();
  for (const cell of run.cells) {
    const key = modelKey(cell.modelRef);
    const cells = groups.get(key) ?? [];
    cells.push(cell);
    groups.set(key, cells);
  }
  return [...groups.entries()].map(([key, cells]) => {
    const latencies = cells.map((cell) => cell.latencyMs);
    // notEvaluated cells (no scorers) are neither pass nor fail — exclude them
    // from the pass-rate denominator so a zero-scorer run doesn't read as 0%.
    const evaluated = cells.filter((cell) => !cell.notEvaluated);
    const passed = evaluated.filter((cell) => cell.passed).length;
    const costs = cells.map((cell) => cell.cost);
    const cost = costs.some((value) => value === null)
      ? null
      : costs.reduce<number>((total, value) => total + (value ?? 0), 0);
    return {
      key,
      label: labelForModel(run, key),
      total: evaluated.length,
      passed,
      passRate: evaluated.length ? passed / evaluated.length : 0,
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      ...(run.batched && latencies.every((ms) => ms === 0) ? { batched: true } : {}),
      cost,
    };
  });
}

/** Pass rates per model on the train and held-out test cases of a dataset. */
export interface SplitStats {
  key: string;
  label: string;
  train: { passed: number; total: number };
  test: { passed: number; total: number };
}

/**
 * Per-model pass rates split by the dataset's `split` tags (untagged cases count as
 * train). Returns an empty list when no case is tagged `test`, so the report shows
 * the block only for datasets that actually hold cases out. Reads the dataset as it
 * is now: retagging a case after a run moves its cells between the two columns.
 */
export function statsBySplit(run: EvalRun, dataset: Dataset | undefined): SplitStats[] {
  if (!dataset?.cases.some((c) => c.split === 'test')) return [];
  const splitOf = new Map<string, 'train' | 'test'>(
    dataset.cases.map((c) => [c.id, c.split === 'test' ? 'test' : 'train'])
  );
  const groups = new Map<string, SplitStats>();
  for (const cell of run.cells) {
    if (cell.notEvaluated) continue;
    const split = splitOf.get(cell.caseId);
    if (!split) continue;
    const key = modelKey(cell.modelRef);
    const entry = groups.get(key) ?? {
      key,
      label: labelForModel(run, key),
      train: { passed: 0, total: 0 },
      test: { passed: 0, total: 0 },
    };
    entry[split].total += 1;
    if (cell.passed) entry[split].passed += 1;
    groups.set(key, entry);
  }
  return [...groups.values()];
}

export interface CriterionStats {
  name: string;
  passed: number;
  total: number;
}

/** Pass rate of each judge criterion across a run's results. */
export function judgeCriteria(run: EvalRun): CriterionStats[] {
  const byCriterion = new Map<string, CriterionStats>();
  for (const cell of run.cells) {
    for (const score of cell.scores) {
      if (score.kind !== 'judge') continue;
      for (const criterion of score.perCriterion ?? []) {
        const current = byCriterion.get(criterion.name) ?? {
          name: criterion.name,
          passed: 0,
          total: 0,
        };
        current.total++;
        if (criterion.pass) current.passed++;
        byCriterion.set(criterion.name, current);
      }
    }
  }
  return [...byCriterion.values()];
}

interface ReportSummaryProps {
  run: EvalRun;
  stats: ModelStats[];
  previousStatsByKey: Map<string, ModelStats>;
  criteria: CriterionStats[];
  /** Per-split pass rates; empty when the dataset holds nothing out. */
  splits?: SplitStats[];
  hasPreviousRun: boolean;
  /** Export and delete. */
  actions?: ReactNode;
  children?: ReactNode;
}

const passRate = ({ passed, total }: { passed: number; total: number }) =>
  total === 0 ? 'Not scored' : `${((passed / total) * 100).toFixed(0)}% (${passed}/${total})`;

const HEAD = 'py-2 pr-3 font-medium';
const CELL = 'py-2 pr-3 tabular-nums';

/** Eval report header, one row per model, and the judge's criteria. */
export function ReportSummary({
  run,
  stats,
  previousStatsByKey,
  criteria,
  splits = [],
  hasPreviousRun,
  actions,
  children,
}: ReportSummaryProps) {
  const splitByKey = new Map(splits.map((split) => [split.key, split]));
  const latency = (model: ModelStats, ms: number) =>
    model.batched ? 'Batch mode' : `${Math.round(ms)}ms`;
  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-sp-14 font-semibold text-sp-text">{run.configName}</h2>
          {run.datasetName && (
            <p className="truncate text-sp-12 text-sp-muted">{run.datasetName}</p>
          )}
        </div>
        {actions}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sp-12" aria-label="Results by model">
          <thead>
            <tr className="border-b border-sp-line text-left text-sp-11 text-sp-muted">
              <th className={HEAD}>Model</th>
              <th className={HEAD}>Pass rate</th>
              {splits.length > 0 && (
                <>
                  <th className={HEAD}>Train</th>
                  <th className={HEAD}>
                    <span className="inline-flex items-center gap-1">
                      Test
                      <HelpTip label="Test">
                        Cases you kept aside while tuning. If train goes up and test does not, the
                        prompt fits only the cases you looked at.
                      </HelpTip>
                    </span>
                  </th>
                </>
              )}
              {hasPreviousRun && <th className={HEAD}>Since last run</th>}
              <th className={HEAD}>p50 latency</th>
              <th className={HEAD}>p95 latency</th>
              <th className={HEAD}>Cost</th>
            </tr>
          </thead>
          <tbody className="text-sp-text">
            {stats.map((model) => {
              const split = splitByKey.get(model.key);
              return (
                <tr key={model.key} className="border-b border-sp-line">
                  <td className="py-2 pr-3">{model.label}</td>
                  <td className={cn(CELL, 'text-sp-14 font-semibold')}>{passRate(model)}</td>
                  {splits.length > 0 && (
                    <>
                      <td className={CELL}>{split && passRate(split.train)}</td>
                      <td className={CELL}>{split && passRate(split.test)}</td>
                    </>
                  )}
                  {hasPreviousRun && (
                    <td className={CELL}>
                      <Delta model={model} previous={previousStatsByKey.get(model.key)} />
                    </td>
                  )}
                  <td className={CELL}>{latency(model, model.p50)}</td>
                  <td className={CELL}>{latency(model, model.p95)}</td>
                  <td className={CELL}>
                    {model.cost === null
                      ? 'Unknown'
                      : model.cost === 0
                        ? 'Free'
                        : `$${model.cost.toFixed(4)}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {criteria.length > 0 && (
        <section>
          <h3 className="sp-label mb-1">Judge criteria</h3>
          <dl className="grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sp-12">
            {criteria.map((criterion) => (
              <Fragment key={criterion.name}>
                <dt className="text-sp-text">{criterion.name}</dt>
                <dd
                  className={cn(
                    'tabular-nums',
                    criterion.total > 0 && criterion.passed === 0
                      ? 'text-destructive'
                      : 'text-sp-text'
                  )}
                >
                  {passRate(criterion)}
                </dd>
              </Fragment>
            ))}
          </dl>
        </section>
      )}

      {children}
    </div>
  );
}

/** Pass-rate change in points; nothing for a model the previous run did not have. */
function Delta({ model, previous }: { model: ModelStats; previous: ModelStats | undefined }) {
  if (!previous) return null;
  const points = Math.round((model.passRate - previous.passRate) * 100);
  if (points === 0) return <span className="text-sp-muted">No change</span>;
  const Arrow = points > 0 ? ArrowUp : ArrowDown;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-0.5',
        points > 0 ? 'text-success' : 'text-destructive'
      )}
    >
      <Arrow className="size-3" aria-hidden />
      <span className="sr-only">{points > 0 ? 'Up' : 'Down'}</span>
      {Math.abs(points)}%
    </span>
  );
}
