import { Play, Square, Trash2 } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import ResizableLayout from '@/components/shared/ResizableLayout';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Floater, Stepper } from '@/components/ui/spatial';
import { Textarea } from '@/components/ui/textarea';
import { formatRelativeTime } from '@/lib/shared/console-format';
import { useArenaRun } from '../hooks/useArenaRun';
import { useModelSelection } from '../hooks/useModelSelection';
import { casePrompt } from '../lib/arenaRunner';
import { estimateArenaCost } from '../lib/costEstimate';
import { computeElo, matchErrorText, unsettledPairs, winRateMatrix } from '../lib/elo';
import { newestFirst } from '../lib/newestFirst';
import { plural } from '../lib/plural';
import { useAiLabStore } from '../store/useAiLabStore';
import { useAiLabUiStore } from '../store/useAiLabUiStore';
import { useArenaStore } from '../store/useArenaStore';
import type { ArenaRun, ModelRef } from '../types';
import { ArenaLeaderboard } from './ArenaLeaderboard';
import { CostEstimateLine } from './CostEstimateLine';
import { EmptyState } from './EmptyState';
import { CONCURRENCY_HELP } from './EvalDraftEditor';
import { FieldLabel } from './FieldLabel';
import { ModelChecklist } from './ModelChecklist';
import { SendUnredactedField } from './SendUnredactedField';

/**
 * Background tint for a win-rate cell: green above 50%, red below, intensity
 * scaled by the distance from even. Low alpha so it works on light and dark
 * surfaces; the number stays the primary signal.
 */
function winRateTint(rate: number): string {
  const intensity = Math.min(1, Math.abs(rate - 0.5) * 2);
  const percent = (32 * intensity).toFixed(1);
  // The success / danger tokens, to match the pass/fail palette used elsewhere.
  const token = rate >= 0.5 ? 'var(--color-success)' : 'var(--color-danger)';
  return `color-mix(in srgb, ${token} ${percent}%, transparent)`;
}

/** Why a run in the picker has no complete ranking. */
const runStateText = (run: ArenaRun) =>
  run.interrupted
    ? 'interrupted'
    : run.status === 'cancelled'
      ? 'stopped'
      : run.status === 'partial'
        ? 'some matches failed'
        : run.status === 'error'
          ? 'failed'
          : 'running';

export function Arena() {
  const providers = useAiLabStore((s) => s.providers);
  const datasets = useAiLabStore((s) => s.datasets);
  const runs = useArenaStore((s) => s.runs);
  const deleteRun = useArenaStore((s) => s.deleteRun);
  const {
    running,
    progress,
    error,
    persistenceError,
    lastRunId,
    pendingReport,
    start,
    stop,
    retrySave,
    dismissPendingReport,
  } = useArenaRun();
  const removeRunReport = useAiLabStore((s) => s.removeRunReport);

  // Config draft + viewed-run selection live in the session UI store so tab
  // switches don't reset them.
  const draft = useAiLabUiStore((s) => s.arenaDraft);
  const patchDraft = useAiLabUiStore((s) => s.patchArenaDraft);
  const arenaRunId = useAiLabUiStore((s) => s.arenaRunId);
  const setArenaRunId = useAiLabUiStore((s) => s.setArenaRunId);
  const setTab = useAiLabUiStore((s) => s.setTab);

  const onSelectionChange = useCallback(
    (sel: string[]) => patchDraft({ selected: sel }),
    [patchDraft]
  );
  const { modelOptions, checklistEntries, selectedSet, toggle, setSelected } = useModelSelection(
    providers,
    draft.selected,
    onSelectionChange
  );

  const run = () => {
    const chosen = modelOptions.filter((m) => selectedSet.has(m.key));
    const judge = modelOptions.find((m) => m.key === draft.judgeKey);
    const dataset = datasets[draft.datasetId];
    if (!dataset || chosen.length < 2 || !judge) return;
    const models: ModelRef[] = chosen.map((m) => ({ providerConfigId: m.cfg.id, model: m.model }));
    const modelLabels = Object.fromEntries(chosen.map((m) => [m.key, m.label]));
    setArenaRunId(null); // follow the new run
    start({
      datasetId: draft.datasetId,
      datasetName: dataset.name,
      models,
      modelLabels,
      judgeModel: { providerConfigId: judge.cfg.id, model: judge.model },
      concurrency: draft.concurrency,
      ...(draft.system.trim() ? { system: draft.system.trim() } : {}),
      ...(draft.sendUnredactedToCloud ? { sendUnredactedToCloud: true } : {}),
    });
  };

  const sortedRuns = useMemo(() => newestFirst(runs), [runs]);

  // Explicit selection wins; otherwise the in-progress/latest run.
  const activeRun = useMemo(() => {
    if (arenaRunId && runs[arenaRunId]) return runs[arenaRunId];
    if (lastRunId && runs[lastRunId]) return runs[lastRunId];
    return sortedRuns[0];
  }, [runs, sortedRuns, arenaRunId, lastRunId]);

  const { confirm: confirmDeleteRun, DialogComponent: DeleteRunDialog } = useConfirmDialog({
    title: 'Delete arena run?',
    description: activeRun
      ? `The "${activeRun.datasetName}" run and its report cannot be restored.`
      : '',
    confirmText: 'Delete run',
    variant: 'destructive',
  });

  const handleDeleteRun = async () => {
    if (!activeRun) return;
    if (!(await confirmDeleteRun())) return;
    deleteRun(activeRun.id);
    // The Reports tab holds a copy of the same run; delete both together.
    if (useAiLabStore.getState().runReports[activeRun.id]) await removeRunReport(activeRun.id);
    setArenaRunId(null);
  };

  // Errored matches are listed, not scored: they never reach the leaderboard.
  const erroredMatches = useMemo(
    () => activeRun?.matches.filter((m) => m.winner === 'error') ?? [],
    [activeRun]
  );

  const leaderboard = useMemo(() => {
    if (!activeRun) return [];
    return computeElo(activeRun.modelKeys, activeRun.matches);
  }, [activeRun]);

  const matrix = useMemo(() => {
    if (!activeRun) return null;
    return winRateMatrix(activeRun.modelKeys, activeRun.matches);
  }, [activeRun]);

  const casesWithoutPrompt =
    datasets[draft.datasetId]?.cases.filter((c) => casePrompt(c.vars) === undefined).length ?? 0;
  const judgeIsContestant = !!draft.judgeKey && selectedSet.has(draft.judgeKey);
  // Same rule as Evals (judgePolicy): a judge never grades its own answers.
  const canRun =
    !!draft.datasetId &&
    selectedSet.size >= 2 &&
    !!draft.judgeKey &&
    !judgeIsContestant &&
    !running;
  const costEstimate = useMemo(() => {
    const dataset = datasets[draft.datasetId];
    if (!dataset || selectedSet.size < 2) return null;
    const judge = modelOptions.find((m) => m.key === draft.judgeKey);
    return estimateArenaCost({
      system: draft.system,
      cases: dataset.cases,
      models: modelOptions
        .filter((m) => selectedSet.has(m.key))
        .map((m) => ({ providerConfigId: m.cfg.id, model: m.model })),
      judge: judge ? { providerConfigId: judge.cfg.id, model: judge.model } : undefined,
      providers,
    });
  }, [
    datasets,
    draft.datasetId,
    draft.judgeKey,
    draft.system,
    modelOptions,
    selectedSet,
    providers,
  ]);
  const runDisabledReason = !draft.datasetId
    ? 'Pick a dataset.'
    : selectedSet.size < 2
      ? 'Select at least two models.'
      : !draft.judgeKey
        ? 'Pick a judge model.'
        : null;

  return (
    <>
      <ResizableLayout defaultSplit={34} minSplit={24} maxSplit={55} gutter>
        {/* Config pane. */}
        <Floater className="relative mr-3 flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4 [&>*]:shrink-0">
          <div className="space-y-1.5">
            <FieldLabel
              htmlFor="arena-dataset"
              help="Every model gets the prompt, input or question variable of each case."
            >
              Dataset
            </FieldLabel>
            <Select value={draft.datasetId} onValueChange={(v) => patchDraft({ datasetId: v })}>
              <SelectTrigger id="arena-dataset">
                <SelectValue placeholder="Select a dataset" />
              </SelectTrigger>
              <SelectContent>
                {Object.values(datasets).map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {casesWithoutPrompt > 0 && (
              <p role="alert" className="text-sp-11 text-warning">
                {plural(casesWithoutPrompt, 'case')} of this dataset{' '}
                {casesWithoutPrompt === 1 ? 'has' : 'have'} no prompt, input or question variable.
                The models would get the variables as JSON text, with no question.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <FieldLabel help="Every model answers every case, and the judge picks the better answer of each pair.">
              Models
            </FieldLabel>
            <ModelChecklist
              models={checklistEntries}
              selected={selectedSet}
              onToggle={toggle}
              onChangeSelected={setSelected}
              onOpenModels={() => setTab('providers')}
            />
          </div>
          <div className="space-y-1.5">
            <FieldLabel htmlFor="arena-judge">Judge model</FieldLabel>
            <Select value={draft.judgeKey} onValueChange={(v) => patchDraft({ judgeKey: v })}>
              <SelectTrigger id="arena-judge">
                <SelectValue placeholder="Select a model" />
              </SelectTrigger>
              <SelectContent>
                {modelOptions.map((m) => (
                  <SelectItem key={m.key} value={m.key}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {judgeIsContestant && (
              <p role="alert" className="text-sp-11 text-destructive">
                The judge is one of the models being compared, and models tend to prefer their own
                answers. Pick a different judge.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <FieldLabel htmlFor="arena-system">System prompt (optional)</FieldLabel>
            <Textarea
              id="arena-system"
              value={draft.system}
              onChange={(e) => patchDraft({ system: e.target.value })}
              rows={2}
            />
          </div>
          <div className="space-y-1.5">
            <FieldLabel help={CONCURRENCY_HELP}>Concurrency</FieldLabel>
            <Stepper
              value={draft.concurrency}
              onChange={(v) => patchDraft({ concurrency: v })}
              min={1}
              max={16}
              className="h-9"
              ariaLabel="Concurrency"
            />
          </div>
          <SendUnredactedField
            id="arena-send-unredacted"
            checked={draft.sendUnredactedToCloud === true}
            onChange={(sendUnredactedToCloud) => patchDraft({ sendUnredactedToCloud })}
            scope="This choice is not saved."
          />
          <div className="space-y-2">
            {running ? (
              <Button variant="destructive" size="cta" onClick={stop} className="w-full">
                <Square className="h-3.5 w-3.5" /> Stop
              </Button>
            ) : (
              <Button variant="cta" size="cta" onClick={run} disabled={!canRun} className="w-full">
                <Play className="h-3.5 w-3.5" /> Run arena
              </Button>
            )}
            {!running && costEstimate && (
              <CostEstimateLine estimate={costEstimate} testId="arena-cost-estimate" />
            )}
            {!running && runDisabledReason && (
              <p className="text-sp-12 text-sp-muted">{runDisabledReason}</p>
            )}
            {progress && progress.phase !== 'done' && (
              <>
                <div className="flex justify-between gap-3 text-sp-12 text-sp-muted tabular-nums">
                  <span>
                    {progress.phase === 'generating' ? 'Getting answers' : 'Judging pairs'}
                  </span>
                  <span>
                    {progress.completed} of {progress.total}
                  </span>
                </div>
                <Progress value={(progress.completed / Math.max(1, progress.total)) * 100} />
              </>
            )}
            {error && <p className="text-sp-12 text-destructive">{error}</p>}
            {persistenceError && <p className="text-sp-12 text-destructive">{persistenceError}</p>}
            {pendingReport && !running && (
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => void retrySave()}>
                  Retry report save
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  title="Discard the unsaved report so you can start a new run"
                  onClick={dismissPendingReport}
                >
                  Discard report
                </Button>
              </div>
            )}
          </div>
        </Floater>

        {/* Leaderboard + matrix. */}
        <Floater className="relative min-h-0 flex-1 overflow-auto p-4">
          {sortedRuns.length > 0 && (
            <div className="mb-4 flex items-center gap-1.5">
              <Select value={activeRun?.id ?? ''} onValueChange={(id) => setArenaRunId(id || null)}>
                <SelectTrigger className="w-72" aria-label="Arena run">
                  <SelectValue placeholder="Select a run" />
                </SelectTrigger>
                <SelectContent>
                  {sortedRuns.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.datasetName} ({formatRelativeTime(r.startedAt)}
                      {r.status === 'done' ? '' : `, ${runStateText(r)}`})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {activeRun && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Delete arena run"
                  title="Delete arena run"
                  onClick={() => void handleDeleteRun()}
                >
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              )}
            </div>
          )}
          {activeRun && leaderboard.length > 0 ? (
            <div className="space-y-6">
              {erroredMatches.length > 0 && (
                <div role="alert" className="rounded-sp-btn bg-destructive/10 px-3 py-2 text-sp-12">
                  <p className="text-destructive">
                    {plural(erroredMatches.length, 'match', 'matches')} failed and{' '}
                    {erroredMatches.length === 1 ? 'is' : 'are'} left out of the ratings.
                  </p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sp-text">
                    {[
                      ...new Set(
                        erroredMatches.map((m) => matchErrorText(m, activeRun.modelLabels))
                      ),
                    ]
                      .slice(0, 3)
                      .map((message) => (
                        <li key={message} className="break-words">
                          {message}
                        </li>
                      ))}
                  </ul>
                </div>
              )}
              <div>
                <ArenaLeaderboard entries={leaderboard} labels={activeRun.modelLabels} />
                <UnsettledHint pairs={unsettledPairs(leaderboard)} labels={activeRun.modelLabels} />
              </div>

              {matrix && (
                <div>
                  <h3 className="sp-label mb-2">How often the row beats the column</h3>
                  <div className="overflow-auto">
                    <table className="border-separate border-spacing-0.5 text-sp-11">
                      <thead>
                        <tr>
                          <th className="p-1.5" aria-label="Model" />
                          {activeRun.modelKeys.map((k) => (
                            <th key={k} className="max-w-[7rem] truncate p-1.5 text-sp-muted">
                              {activeRun.modelLabels[k] ?? k}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {activeRun.modelKeys.map((r) => (
                          <tr key={r}>
                            <td className="max-w-[7rem] truncate p-1.5 text-sp-muted">
                              {activeRun.modelLabels[r] ?? r}
                            </td>
                            {activeRun.modelKeys.map((c) => {
                              const cell = matrix[r]?.[c];
                              const rate = cell?.rate;
                              return (
                                <td
                                  key={c}
                                  className="rounded-sp-chip px-2.5 py-1.5 text-center tabular-nums"
                                  style={
                                    r !== c && rate !== null && rate !== undefined
                                      ? { backgroundColor: winRateTint(rate) }
                                      : undefined
                                  }
                                >
                                  {r !== c &&
                                    (rate === null || rate === undefined ? (
                                      <span className="text-sp-muted">
                                        {cell?.ties ? 'Tied' : 'No result'}
                                      </span>
                                    ) : (
                                      `${Math.round(rate * 100)}%`
                                    ))}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <EmptyState message="Run the arena to rank your models against each other." />
          )}
        </Floater>
      </ResizableLayout>

      <DeleteRunDialog />
    </>
  );
}

/** Says which adjacent ranks a few more matches could swap, and roughly how many. */
function UnsettledHint({
  pairs,
  labels,
}: {
  pairs: ReturnType<typeof unsettledPairs>;
  labels: Record<string, string>;
}) {
  if (pairs.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1 text-sp-12 text-sp-muted">
      {pairs.map((p) => (
        <li key={`${p.higher}|${p.lower}`}>
          {labels[p.higher] ?? p.higher} and {labels[p.lower] ?? p.lower} are too close to rank.
          {p.moreGames !== undefined &&
            ` About ${plural(p.moreGames, 'more match', 'more matches')} each should separate them.`}
        </li>
      ))}
    </ul>
  );
}
