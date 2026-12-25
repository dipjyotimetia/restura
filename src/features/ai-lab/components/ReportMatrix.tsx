import { summarizeVars } from '@shared/ai-lab/summarizeVars';
import { ChevronRight } from 'lucide-react';
import { Fragment, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';
import { modelKey } from '../lib/modelOptions';
import type { Dataset, DatasetCase, EvalCellResult, EvalRun } from '../types';
import { CompletionBadge } from './CompletionBadge';
import { labelForModel, type ModelStats } from './ReportSummary';
import { SCORER_LABEL } from './ScorerEditor';
import { ShowMore, useShowMore } from './ShowMore';
import { VerdictChip } from './VerdictChip';

interface ReportMatrixProps {
  run: EvalRun;
  dataset?: Dataset;
  stats: ModelStats[];
  drillCaseId: string | null;
  onDrillCaseChange: (caseId: string | null) => void;
  /** Save a failed cell's case to the regression dataset. */
  onSaveRegression?: (cell: EvalCellResult, source: DatasetCase) => void;
}

/** One row per case with each model's verdict; a row opens to the answers and scores. */
export function ReportMatrix({
  run,
  dataset,
  stats,
  drillCaseId,
  onDrillCaseChange,
  onSaveRegression,
}: ReportMatrixProps) {
  const cells = useMemo(() => {
    const byCase = new Map<string, Map<string, EvalCellResult>>();
    for (const cell of run.cells) {
      const row = byCase.get(cell.caseId) ?? new Map<string, EvalCellResult>();
      row.set(modelKey(cell.modelRef), cell);
      byCase.set(cell.caseId, row);
    }
    return byCase;
  }, [run]);
  const caseById = useMemo(
    () => new Map((dataset?.cases ?? []).map((item) => [item.id, item])),
    [dataset]
  );
  // Cases with a failure first, so the cap never hides one behind cases that passed.
  const rows = useMemo(
    () =>
      [...cells]
        .map(([caseId, byModel], index) => ({
          caseId,
          byModel,
          number: index + 1,
          failed: [...byModel.values()].some((cell) => !cell.passed && !cell.notEvaluated),
        }))
        .sort((a, b) => Number(b.failed) - Number(a.failed)),
    [cells]
  );
  const { shown, hidden, showMore } = useShowMore(rows, 25);

  if (rows.length === 0 || stats.length === 0) return null;

  return (
    <section className="space-y-1">
      <h3 className="sp-label">Cases</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sp-12">
          <thead>
            <tr className="border-b border-sp-line text-left text-sp-11 text-sp-muted">
              <th className="py-2 pr-3 font-medium">Case</th>
              {stats.map(({ key }) => (
                <th
                  key={key}
                  className="max-w-[9rem] truncate px-1.5 py-2 text-center font-medium"
                  title={labelForModel(run, key)}
                >
                  {labelForModel(run, key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(({ caseId, byModel, number }) => {
              const source = caseById.get(caseId);
              const open = drillCaseId === caseId;
              const toggle = () => onDrillCaseChange(open ? null : caseId);
              return (
                <Fragment key={caseId}>
                  <tr
                    className={cn(
                      'cursor-pointer border-b border-sp-line transition-colors hover:bg-sp-hover',
                      open && 'bg-sp-active'
                    )}
                    onClick={toggle}
                  >
                    <td className="max-w-[24rem] py-1.5 pr-3">
                      {/* Row click stays for mouse users; the button gives keyboard access. */}
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggle();
                        }}
                        className="flex max-w-full items-center gap-2 rounded-sp-chip text-left text-sp-text"
                      >
                        <ChevronRight
                          className={cn(
                            'size-3.5 shrink-0 text-sp-muted transition-transform',
                            open && 'rotate-90'
                          )}
                          aria-hidden
                        />
                        <span className="shrink-0">Case {number}</span>
                        <span className="truncate text-sp-muted">
                          {source ? summarizeVars(source.vars, 2, 20) : caseId.slice(0, 8)}
                        </span>
                      </button>
                    </td>
                    {stats.map(({ key }) => {
                      const cell = byModel.get(key);
                      return (
                        <td key={key} className="px-1.5 py-1.5 text-center">
                          {cell && (
                            <VerdictChip passed={cell.passed} notEvaluated={cell.notEvaluated} />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={stats.length + 1} className="py-3">
                        <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(280px,1fr))]">
                          {[...byModel].map(([key, cell]) => (
                            <ResultCard
                              key={key}
                              cell={cell}
                              label={labelForModel(run, key)}
                              onSaveRegression={
                                onSaveRegression && source && !cell.passed && !cell.notEvaluated
                                  ? () => onSaveRegression(cell, source)
                                  : undefined
                              }
                            />
                          ))}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <ShowMore hidden={hidden} onClick={showMore} />
    </section>
  );
}

/** One model's answer to a case, and what each scorer made of it. */
function ResultCard({
  cell,
  label,
  onSaveRegression,
}: {
  cell: EvalCellResult;
  label: string;
  onSaveRegression: (() => void) | undefined;
}) {
  return (
    <article className="flex flex-col gap-2 rounded-sp-card bg-sp-surface-lo p-3 text-sp-12">
      <div className="flex items-center gap-2">
        <span className="mr-auto truncate font-medium text-sp-text">{label}</span>
        <CompletionBadge stopReason={cell.stopReason} />
        <VerdictChip passed={cell.passed} notEvaluated={cell.notEvaluated} />
      </div>
      {cell.executed && (
        <div className="flex gap-3 font-mono text-sp-11 text-sp-muted">
          <span>HTTP {cell.executed.status}</span>
          <span>{Math.round(cell.executed.latencyMs)}ms</span>
        </div>
      )}
      <div className="max-h-40 overflow-auto whitespace-pre-wrap text-sp-text">
        {cell.error && <span className="block text-destructive">{cell.error}</span>}
        {cell.output || (!cell.error && <span className="text-sp-muted">Empty</span>)}
      </div>
      {cell.scores.map((score, index) => (
        <div key={index} className="text-sp-muted">
          <div className="flex items-center gap-2">
            <span className="mr-auto">{SCORER_LABEL[score.kind]}</span>
            {score.score !== undefined && (
              <span className="tabular-nums">{score.score.toFixed(2)}</span>
            )}
            <VerdictChip passed={score.passed} />
          </div>
          {score.detail && <p>{score.detail}</p>}
        </div>
      ))}
      {onSaveRegression && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          title="Copies this case into the Regression cases dataset"
          onClick={onSaveRegression}
        >
          Save as regression case
        </Button>
      )}
    </article>
  );
}
